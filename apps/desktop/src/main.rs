#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::Value;
use std::{
    process::{Child, Command},
    sync::Mutex,
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, State, Theme,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
fn apply_windows_mica(window: &tauri::WebviewWindow, dark: bool) {
    use std::ffi::c_void;
    #[repr(C)]
    struct Margins {
        left: i32,
        right: i32,
        top: i32,
        bottom: i32,
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
        fn DwmExtendFrameIntoClientArea(hwnd: *mut c_void, margins: *const Margins) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowLongPtrW(hwnd: *mut c_void, n_index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    const GWL_STYLE: i32 = -16;
    const WS_SYSMENU: isize = 0x0008_0000;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    const DWMWCP_ROUND: i32 = 2;
    const DWMSBT_MAINWINDOW: i32 = 2; // Windows 11 原生 Mica 云母材质

    let _ = window.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
    if let Ok(hwnd) = window.hwnd() {
        let raw = hwnd.0 as *mut c_void;
        let dark_val: i32 = if dark { 1 } else { 0 };
        let margins = Margins {
            left: -1,
            right: -1,
            top: -1,
            bottom: -1,
        };
        unsafe {
            // 移除 WS_SYSMENU 防止 DWM 在全窗透明玻璃帧右上角重复绘制系统三按钮导致重影
            let style = GetWindowLongPtrW(raw, GWL_STYLE);
            if (style & WS_SYSMENU) != 0 {
                SetWindowLongPtrW(raw, GWL_STYLE, style & !WS_SYSMENU);
                SetWindowPos(
                    raw,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
                );
            }
            // 扩展全窗玻璃帧：0 白边 + 原生柔和投影 + Win11 硬件圆角 + 系统 Mica 云母
            let _ = DwmExtendFrameIntoClientArea(raw, &margins);
            let _ = DwmSetWindowAttribute(
                raw,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &DWMWCP_ROUND as *const _ as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_val as *const _ as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &DWMSBT_MAINWINDOW as *const _ as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

struct Service(Mutex<Option<Child>>);
#[derive(Default)]
struct AuthorizationPage(Mutex<Option<reqwest::Url>>);
struct LocalHttp(reqwest::Client);

fn build_local_http() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .expect("local http client")
}

fn gateway_command() -> std::io::Result<Command> {
    let exe = std::env::current_exe()?.with_file_name(if cfg!(windows) {
        "devcontext-gateway.exe"
    } else {
        "devcontext-gateway"
    });
    let mut command = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

fn spawn_gateway() -> std::io::Result<Child> {
    gateway_command()?.arg("serve").spawn()
}

fn endpoint(path: &str) -> String {
    let port = std::env::var("DEVCONTEXT_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(17867);
    format!("http://127.0.0.1:{port}/{path}")
}

#[tauri::command]
async fn status(http: State<'_, LocalHttp>) -> Result<Value, String> {
    http.0
        .get(endpoint("status"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pair_device(
    http: State<'_, LocalHttp>,
    page: State<'_, AuthorizationPage>,
) -> Result<Value, String> {
    let mut device: Value = http
        .0
        .post(endpoint("pair"))
        .json(&serde_json::json!({}))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let url = reqwest::Url::parse(device["url"].as_str().ok_or("缺少授权地址")?)
        .map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.path() != "/user/"
        || !url.fragment().is_some_and(|f| f.starts_with("device/"))
    {
        return Err("无效的设备授权地址".into());
    }
    *page.0.lock().map_err(|_| "授权地址不可用")? = Some(url.clone());
    device["opened"] = Value::Bool(open::that(url.as_str()).is_ok());
    Ok(device)
}

#[tauri::command]
fn reopen_authorization(page: State<'_, AuthorizationPage>) -> Result<(), String> {
    let url = page
        .0
        .lock()
        .map_err(|_| "授权地址不可用")?
        .clone()
        .ok_or("请重新申请授权")?;
    open::that(url.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn login(http: State<'_, LocalHttp>, email: String, password: String) -> Result<(), String> {
    http.0
        .post(endpoint("login"))
        .json(&serde_json::json!({ "email": email, "password": password }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn logout(http: State<'_, LocalHttp>) -> Result<(), String> {
    http.0
        .post(endpoint("logout"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn open_workspace(url: String) -> Result<(), String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("无效的工作台地址".into());
    }
    open::that(parsed.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, dark: bool) -> Result<(), String> {
    #[cfg(windows)]
    apply_windows_mica(&window, dark);
    #[cfg(not(windows))]
    {
        let _ = window.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
    }
    Ok(())
}

#[tauri::command]
fn minimize_window(window: tauri::Window) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|e| e.to_string())?;
    if maximized {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn hide_window(window: tauri::Window) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

fn updater(app: &tauri::AppHandle, version: &str) -> Result<tauri_plugin_updater::Updater, String> {
    let next = semver::Version::parse(version).map_err(|_| "无效的更新版本")?;
    if !next.pre.is_empty() || !next.build.is_empty() || next <= app.package_info().version {
        return Err("客户端版本无效或已更新".into());
    }
    let mut builder = app.updater_builder();
    if let Some(key) = option_env!("DEVCONTEXT_UPDATE_PUBLIC_KEY").filter(|key| !key.is_empty()) {
        builder = builder.pubkey(key);
    }
    builder
        .endpoints(vec![format!(
            "https://github.com/HappyThis/dev-context/releases/download/client-v{next}/latest.json"
        )
        .parse()
        .unwrap()])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}

async fn gateway_task(task: &'static str, version: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = gateway_command()
            .map_err(|e| e.to_string())?
            .args([task, &version])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Value, String> {
    gateway_task("check-updates", app.package_info().version.to_string()).await
}

#[tauri::command]
async fn install_plugin(version: String) -> Result<Value, String> {
    gateway_task("update-plugin", version).await
}

#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    service: State<'_, Service>,
    version: String,
) -> Result<(), String> {
    let update = updater(&app, &version)?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("没有可用更新")?;
    if update.version != version {
        return Err("可用版本已变化，请重新检查".into());
    }
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    let mut child = service.0.lock().map_err(|_| "服务状态不可用")?;
    let owned = child.as_mut().ok_or("请先结束独立启动的 Gateway")?;
    if owned.try_wait().map_err(|e| e.to_string())?.is_some() {
        return Err("请先结束独立启动的 Gateway".into());
    }
    if !gateway_command()
        .map_err(|e| e.to_string())?
        .arg("stop")
        .status()
        .map_err(|e| e.to_string())?
        .success()
    {
        return Err("Gateway 未确认停止，已取消安装".into());
    }
    owned.wait().map_err(|e| e.to_string())?;
    if let Err(e) = update.install(bytes) {
        *child = spawn_gateway().ok();
        return Err(e.to_string());
    }
    drop(child);
    app.restart()
}

fn init_autostart(app: &tauri::App) -> bool {
    let manager = app.autolaunch();
    if std::env::var_os("DEVCONTEXT_NO_AUTOSTART").is_none() {
        if let Ok(dir) = app.path().app_config_dir() {
            let marker = dir.join("autostart_initialized");
            if !marker.exists() {
                let _ = manager.enable();
                if std::fs::create_dir_all(&dir).is_ok() {
                    let _ = std::fs::write(&marker, b"1");
                }
            }
        }
    }
    manager.is_enabled().unwrap_or(false)
}

fn main() {
    let silent = std::env::args().any(|arg| arg == "--autostart");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            app.manage(AuthorizationPage::default());
            app.manage(LocalHttp(build_local_http()));
            app.manage(Service(Mutex::new(Some(spawn_gateway()?))));
            let autostart_enabled = init_autostart(app);
            if let Some(w) = app.get_webview_window("main") {
                #[cfg(windows)]
                apply_windows_mica(&w, false);
                if !silent {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            let show = MenuItem::with_id(app, "show", "打开 DevContext", true, None::<&str>)?;
            let autostart_item = CheckMenuItem::with_id(
                app,
                "autostart",
                "开机自动启动",
                true,
                autostart_enabled,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "退出 DevContext", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &autostart_item, &sep, &quit])?;
            let autostart_menu = autostart_item.clone();
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("DevContext")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    }
                })
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "autostart" => {
                        let manager = app.autolaunch();
                        let currently = manager.is_enabled().unwrap_or(false);
                        let next = if currently {
                            manager.disable().is_err()
                        } else {
                            manager.enable().is_ok()
                        };
                        let _ = autostart_menu.set_checked(next);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            pair_device,
            reopen_authorization,
            status,
            login,
            logout,
            open_workspace,
            set_window_theme,
            minimize_window,
            toggle_maximize,
            hide_window,
            check_update,
            install_plugin,
            install_update
        ])
        .build(tauri::generate_context!())
        .expect("desktop startup failed");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(mut child) = app.state::<Service>().0.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
}
