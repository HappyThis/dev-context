#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::Value;
use std::{
    process::{Child, Command},
    sync::Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, State,
};
use tauri_plugin_updater::UpdaterExt;

struct Service(Mutex<Option<Child>>);
#[derive(Default)]
struct AuthorizationPage(Mutex<Option<reqwest::Url>>);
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
async fn status() -> Result<Value, String> {
    reqwest::get(endpoint("status"))
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
async fn pair_device(page: State<'_, AuthorizationPage>) -> Result<Value, String> {
    let mut device: Value = reqwest::Client::new()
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
async fn login(email: String, password: String) -> Result<(), String> {
    reqwest::Client::new()
        .post(endpoint("login"))
        .json(&serde_json::json!({ "email":email,"password":password}))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn updater(app: &tauri::AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let key =
        option_env!("DEVCONTEXT_UPDATE_PUBLIC_KEY").ok_or("此本地构建尚未配置签名更新渠道")?;
    app.updater_builder()
        .pubkey(key)
        .endpoints(vec![
            "https://github.com/HappyThis/dev-context/releases/latest/download/latest.json"
                .parse()
                .unwrap(),
        ])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(updater(&app)?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .map(|u| u.version))
}
#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    service: State<'_, Service>,
    version: String,
) -> Result<(), String> {
    let update = updater(&app)?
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
fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            app.manage(AuthorizationPage::default());
            app.manage(Service(Mutex::new(Some(spawn_gateway()?))));
            let show = MenuItem::with_id(app, "show", "打开 Gateway", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Gateway", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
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
            check_update,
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
