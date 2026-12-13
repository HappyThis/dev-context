use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use std::io::{Cursor, Write};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const ID: &str = "devcontext@devcontext";
const MANIFEST: &str = ".codex-plugin/plugin.json";

fn token(a: &App, scope: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{scope}:{}", a.local_token)))
}

pub fn authenticate(
    a: &App,
    h: &HeaderMap,
    scope: &str,
) -> std::result::Result<(), (StatusCode, String)> {
    browser(a, h)?;
    if h.get(format!("x-devcontext-{scope}"))
        .and_then(|s| s.to_str().ok())
        == Some(token(a, scope).as_str())
    {
        return Ok(());
    }
    ipc(a, h)
}

fn codex(args: &[&str]) -> Result<Vec<u8>> {
    let mut cmd = Command::new(env::var_os("DEVCONTEXT_CODEX").unwrap_or_else(|| {
        #[cfg(target_os = "macos")]
        for path in [
            "/Applications/Codex.app/Contents/Resources/codex",
            "/opt/homebrew/bin/codex",
            "/usr/local/bin/codex",
        ] {
            if Path::new(path).is_file() {
                return path.into();
            }
        }
        "codex".into()
    }));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd
        .args(args)
        .output()
        .map_err(|_| "未找到 Codex CLI，请检查 PATH")?;
    if !out.status.success() {
        return Err(format!(
            "Codex 执行 {} 失败，请检查 CLI 和本地插件市场",
            args[..2].join(" ")
        )
        .into());
    }
    Ok(out.stdout)
}

fn installed() -> Result<Option<Version>> {
    let v: Value = serde_json::from_slice(&codex(&["plugin", "list", "--json"])?)?;
    let plugins = v["installed"].as_array().ok_or("无法读取插件列表")?;
    match plugins
        .iter()
        .find(|p| p["pluginId"] == ID && p["installed"] == true)
    {
        Some(p) => Ok(Some(Version::parse(
            p["version"].as_str().ok_or("缺少插件版本")?,
        )?)),
        None => Ok(None),
    }
}

pub async fn check(a: &App, client: &str) -> Result<Value> {
    let current = Version::parse(client)?;
    let plugin = installed();
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else {
        env::consts::OS
    };
    let mut report = json!({"client":client, "plugin":plugin.as_ref().ok().and_then(|p| p.as_ref()).map(ToString::to_string),
        "plugin_known":plugin.is_ok(),"platform":format!("{os}-{}",env::consts::ARCH)});
    let mut reported = false;
    if let Some((_, _, token)) = a.identity()? {
        if let Ok(resp) = a
            .client
            .post(format!("{}/api/versions", a.backend))
            .bearer_auth(&token)
            .json(&report)
            .send()
            .await
        {
            a.check_auth_status(resp.status(), &token)?;
            reported = resp.status().is_success();
        }
    }
    report["reported"] = json!(reported);
    let mut catalog: Value = match a
        .client
        .get(format!("{}/api/releases", a.backend))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json().await?,
        _ => json!({"stale":true}),
    };
    let last = read_setting(&a.db()?, &format!("tools:{}", a.backend))?;
    report["restart"] = json!(
        matches!((last.as_deref(),catalog["mcp_revision"].as_str()),(Some(prev),Some(new)) if prev!=new)
    );
    for name in ["client", "plugin"] {
        if let Some(latest) = catalog[name]["version"].as_str() {
            let next = Version::parse(latest)?;
            let available = if name == "client" {
                next > current
            } else {
                match &plugin {
                    Ok(Some(old)) => next > *old,
                    Ok(None) => true,
                    Err(_) => false,
                }
            };
            catalog[name]["available"] = json!(available);
        }
    }
    report["latest"] = catalog;
    Ok(report)
}

fn valid_file(name: &str) -> bool {
    matches!(name, MANIFEST | ".mcp.json" | "hooks/hooks.json")
        || (name.starts_with("skills/")
            && name.split('/').all(|s| {
                !s.is_empty()
                    && !s.starts_with('.')
                    && !s.ends_with('.')
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            }))
}

fn extract(bytes: &[u8], dir: &Path) -> Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
    if archive.len() > 256 {
        return Err("插件文件过多".into());
    }
    let mut remaining = MAX_BYTES as u64;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i)?;
        let name = file.name()?;
        if !valid_file(&name) || file.is_symlink() || file.is_dir() || file.size() > remaining {
            return Err("插件包路径或大小无效".into());
        }
        let path = dir.join(name.as_ref());
        fs::create_dir_all(path.parent().unwrap())?;
        let mut out = fs::File::create_new(path)?;
        let n = io::copy(&mut (&mut file).take(remaining + 1), &mut out)?;
        if n != file.size() {
            return Err("插件大小校验失败".into());
        }
        remaining -= n;
    }
    Ok(())
}

fn verify(bytes: &[u8], sig: &[u8], version: &str) -> Result<()> {
    let config: Value = serde_json::from_str(include_str!("../../desktop/tauri.conf.json"))?;
    let key = option_env!("DEVCONTEXT_UPDATE_PUBLIC_KEY")
        .filter(|k| !k.is_empty())
        .unwrap_or(
            config["plugins"]["updater"]["pubkey"]
                .as_str()
                .ok_or("缺少更新公钥")?,
        );
    let pk = PublicKey::decode(&String::from_utf8(STANDARD.decode(key)?)?)?;
    let signature = Signature::decode(&String::from_utf8(
        STANDARD.decode(std::str::from_utf8(sig)?.trim())?,
    )?)?;
    pk.verify(bytes, &signature, false)?;
    if !signature
        .trusted_comment()
        .split('\t')
        .any(|s| s.strip_prefix("version:") == Some(version))
    {
        return Err("插件签名版本不匹配".into());
    }
    Ok(())
}

async fn download(
    client: &reqwest::Client,
    version: &str,
    asset: &str,
    max: usize,
) -> Result<Vec<u8>> {
    let mut r = client
        .get(format!(
            "https://github.com/HappyThis/dev-context/releases/download/plugin-v{version}/{asset}"
        ))
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await? {
        if bytes.len() + chunk.len() > max {
            return Err("插件包过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn update(a: &App, version: &str) -> Result<Value> {
    let next = Version::parse(version)?;
    if !next.pre.is_empty() || !next.build.is_empty() || installed()?.is_some_and(|old| old >= next)
    {
        return Err("插件版本无效或已经更新".into());
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(60))
        .build()?;
    let sig = download(&client, version, "devcontext.zip.sig", 4096).await?;
    let bytes = download(&client, version, "devcontext.zip", MAX_BYTES).await?;
    verify(&bytes, &sig, version).map_err(|_| "插件签名校验失败，已取消安装")?;
    let dir = tempfile::tempdir()?;
    extract(&bytes, dir.path())?;
    if manifest_version(dir.path())? != next {
        return Err("插件清单版本不匹配".into());
    }
    install_local(a, dir.path())
}

fn manifest_version(source: &Path) -> Result<Version> {
    let info: Value = serde_json::from_slice(&fs::read(source.join(MANIFEST))?)?;
    if info["name"] != "devcontext" {
        return Err("插件名称无效".into());
    }
    Ok(Version::parse(info["version"].as_str().ok_or("缺少版本")?)?)
}

fn copy_files(root: &Path, source: &Path, dest: &Path) -> Result<()> {
    fs::create_dir_all(dest)?;
    for item in fs::read_dir(source)? {
        let item = item?;
        let kind = item.file_type()?;
        let path = item.path();
        let target = dest.join(item.file_name());
        if kind.is_dir() {
            copy_files(root, &path, &target)?;
        } else if kind.is_file()
            && valid_file(
                &path
                    .strip_prefix(root)?
                    .to_string_lossy()
                    .replace('\\', "/"),
            )
        {
            fs::copy(path, target)?;
        }
    }
    Ok(())
}

fn configure(a: &App, dir: &Path) -> Result<()> {
    let header = a.dir.join("hook.header");
    let mut f = tempfile::NamedTempFile::new_in(&a.dir)?;
    writeln!(f, "x-devcontext-hook: {}", token(a, "hook"))?;
    f.persist(&header)?;
    let path = header.to_str().ok_or("无效的 Gateway 目录")?;
    let port = a.port.to_string();
    let hooks = dir.join("hooks/hooks.json");
    let mut config: Value = serde_json::from_slice(&fs::read(&hooks)?)?;
    for groups in config["hooks"]
        .as_object_mut()
        .ok_or("缺少 hooks")?
        .values_mut()
    {
        for group in groups.as_array_mut().ok_or("无效的 hooks")? {
            for hook in group["hooks"].as_array_mut().ok_or("无效的 hook")? {
                for name in ["command", "commandWindows"] {
                    if let Some(cmd) = hook[name].as_str() {
                        let escaped =
                            path.replace('\'', if name == "command" { "'\\''" } else { "''" });
                        hook[name] = json!(cmd
                            .replace("{{port}}", &port)
                            .replace("{{header}}", &format!("'@{escaped}'")));
                    }
                }
            }
        }
    }
    fs::write(hooks, serde_json::to_vec_pretty(&config)?)?;
    let mcp = dir.join(".mcp.json");
    let rendered = fs::read_to_string(&mcp)?
        .replace("{{port}}", &port)
        .replace("{{token}}", &token(a, "mcp"));
    serde_json::from_str::<Value>(&rendered)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&mcp, fs::Permissions::from_mode(0o600))?;
    }
    fs::write(mcp, rendered)?;
    Ok(())
}

pub fn install_local(a: &App, source: &Path) -> Result<Value> {
    let version = manifest_version(source)?;
    let data = env::var_os("DEVCONTEXT_DATA")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".local/share/devcontext-dev"));
    fs::create_dir_all(&data)?;
    let guard = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("install.lock"))?;
    guard.try_lock().map_err(|_| "已有插件安装任务")?;
    let market = data.join("marketplace");
    if market.exists() {
        let previous: Value =
            serde_json::from_slice(&fs::read(market.join(".agents/plugins/marketplace.json"))?)?;
        if market.is_symlink()
            || previous["name"] != "devcontext"
            || previous["plugins"].as_array().map(Vec::len) != Some(1)
            || previous["plugins"][0]["name"] != "devcontext"
        {
            return Err("目标目录已有其他插件市场，已取消安装".into());
        }
    }
    let work = tempfile::tempdir_in(&data)?;
    let staged = work.path().join("new");
    let dest = staged.join("integrations/codex");
    copy_files(source, source, &dest)?;
    configure(a, &dest)?;
    let manifest = staged.join(".agents/plugins/marketplace.json");
    fs::create_dir_all(manifest.parent().unwrap())?;
    fs::write(
        manifest,
        serde_json::to_vec_pretty(&json!({
            "name":"devcontext","interface":{"displayName":"DevContext"},
            "plugins":[{"name":"devcontext","source":{"source":"local","path":"./integrations/codex"},
            "policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},"category":"Developer Tools"}]
        }))?,
    )?;
    let changed = fs::read(market.join("integrations/codex/hooks/hooks.json")).ok()
        != Some(fs::read(dest.join("hooks/hooks.json"))?);
    let old = data.join("marketplace.previous");
    if old.exists() {
        return Err("上次安装未完成，请检查 marketplace.previous".into());
    }
    let previous = market.exists();
    if previous {
        fs::rename(&market, &old)?;
    }
    let register = || -> Result<()> {
        codex(&[
            "plugin",
            "marketplace",
            "add",
            market.to_str().ok_or("无效的市场路径")?,
        ])?;
        codex(&["plugin", "add", ID])?;
        Ok(())
    };
    let apply = || -> Result<()> {
        fs::rename(&staged, &market)?;
        register()?;
        if installed()?.as_ref() != Some(&version) {
            return Err("Codex 插件版本核对失败".into());
        }
        Ok(())
    };
    if let Err(e) = apply() {
        if market.exists() {
            fs::rename(&market, &staged)?;
        }
        if previous {
            fs::rename(&old, &market)?;
            let _ = register();
        }
        return Err(e);
    }
    if previous {
        fs::rename(old, work.path().join("previous"))?;
    }
    Ok(json!({"version":version.to_string(),"hooks_changed":changed}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn package_paths_are_confined() {
        assert!(valid_file("skills/example/SKILL.md"));
        for name in [
            "../plugin.json",
            "skills/../a",
            "skills//b",
            "skills/C:/a",
            "skills/a\\b",
            "evil.exe",
        ] {
            assert!(!valid_file(name));
        }
    }
}
