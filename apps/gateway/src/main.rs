use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Html,
    routing::{get, post},
    Json, Router,
};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, BufRead, Read},
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;
use uuid::Uuid;

type Error = Box<dyn std::error::Error + Send + Sync>;
type Result<T> = std::result::Result<T, Error>;
type Response = std::result::Result<Json<Value>, (StatusCode, String)>;

#[derive(Clone)]
struct App {
    dir: PathBuf,
    backend: String,
    port: u16,
    local_token: String,
    backend_unavailable: std::sync::Arc<std::sync::atomic::AtomicBool>,
    shutdown: std::sync::Arc<tokio::sync::Notify>,
    client: reqwest::Client,
}
impl App {
    fn db(&self) -> Result<Connection> {
        let c = Connection::open(self.dir.join("gateway.sqlite"))?;
        c.busy_timeout(Duration::from_secs(3))?;
        Ok(c)
    }
    fn identity(&self) -> Result<Option<(String, String, String)>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .db()?
            .query_row(
                "SELECT email,org,token FROM identity WHERE backend=?1",
                [&self.backend],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }
    fn check_auth_status(&self, status: StatusCode, token: &str) -> Result<()> {
        if status == StatusCode::UNAUTHORIZED {
            self.db()?.execute(
                "DELETE FROM identity WHERE backend=?1 AND token=?2",
                params![self.backend, token],
            )?;
        }
        Ok(())
    }
    fn endpoint(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}/{}", self.port, path)
    }
}
fn home() -> Result<PathBuf> {
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or("missing user home".into())
}
fn migrate_queue(db: &mut Connection) -> Result<()> {
    if db.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))? != 0 {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))? == 0 {
        tx.execute(
            "UPDATE queue AS q SET payload=json_set(q.payload,'$.occurred_at',a.captured)
             FROM activity AS a WHERE (a.backend,a.org,a.event_key)=(q.backend,q.org,q.event_key)
             AND json_type(q.payload,'$.occurred_at') IS NULL",
            [],
        )?;
        let unknown: u32 = tx.query_row(
            "SELECT count(*) FROM queue WHERE json_type(payload,'$.occurred_at') IS NULL",
            [],
            |row| row.get(0),
        )?;
        if unknown != 0 {
            return Err("queued events are missing their local capture timestamp".into());
        }
        tx.pragma_update(None, "user_version", 1)?;
    }
    tx.commit()?;
    Ok(())
}
fn read_setting(c: &Connection, key: &str) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(c.query_row("SELECT v FROM settings WHERE k=?1", [key], |r| r.get(0))
        .optional()?)
}
fn validate_backend(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let url = Url::parse(trimmed)?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    {
        return Err("use HTTPS for remote DevContext servers".into());
    }
    Ok(trimmed.to_owned())
}
fn resolve_backend(
    c: &Connection,
    env_api: Option<String>,
    compiled_default: Option<&str>,
) -> Result<(String, bool)> {
    let saved = read_setting(c, "backend")?;
    if let Some(raw) = env_api.filter(|v| !v.trim().is_empty()) {
        let backend = validate_backend(&raw)?;
        let switched = saved.as_deref() != Some(backend.as_str());
        c.execute(
            "INSERT OR REPLACE INTO settings(k,v) VALUES('backend',?1)",
            [&backend],
        )?;
        return Ok((backend, switched));
    }
    if let Some(raw) = saved.filter(|v| !v.trim().is_empty()) {
        return Ok((validate_backend(&raw)?, false));
    }
    if let Some(raw) = compiled_default.filter(|v| !v.trim().is_empty()) {
        return Ok((validate_backend(raw)?, false));
    }
    Ok(("http://127.0.0.1:17865".into(), false))
}
fn app() -> Result<App> {
    let dir = env::var_os("DEVCONTEXT_GATEWAY_HOME")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".devcontext"));
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    let mut c = Connection::open(dir.join("gateway.sqlite"))?;
    c.busy_timeout(Duration::from_secs(3))?;
    c.execute_batch("PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity(backend TEXT PRIMARY KEY,email TEXT NOT NULL,org TEXT NOT NULL,token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity(backend TEXT NOT NULL,org TEXT NOT NULL,event_key TEXT NOT NULL,session TEXT NOT NULL,kind TEXT NOT NULL,roots TEXT NOT NULL,bytes INTEGER NOT NULL,captured INTEGER NOT NULL DEFAULT(unixepoch()),delivered INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(backend,org,event_key));
      CREATE INDEX IF NOT EXISTS activity_recent ON activity(backend,org,captured DESC);
      CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY,backend TEXT NOT NULL,org TEXT NOT NULL,event_key TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(backend,org,event_key));")?;
    migrate_queue(&mut c)?;
    c.execute(
        "INSERT OR IGNORE INTO settings VALUES('ipc',?1)",
        [Uuid::new_v4().to_string()],
    )?;
    let (backend, switched) = resolve_backend(
        &c,
        env::var("DEVCONTEXT_API").ok(),
        option_env!("DEVCONTEXT_DEFAULT_API"),
    )?;
    let mut client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10));
    let env_ca = env::var_os("DEVCONTEXT_CA_CERT").filter(|v| !v.is_empty());
    let ca_path: Option<PathBuf> = if let Some(path) = env_ca {
        let p = PathBuf::from(path);
        if let Some(s) = p.to_str() {
            c.execute(
                "INSERT OR REPLACE INTO settings(k,v) VALUES('ca_cert',?1)",
                [s],
            )?;
        }
        Some(p)
    } else if switched {
        c.execute("DELETE FROM settings WHERE k='ca_cert'", [])?;
        None
    } else {
        read_setting(&c, "ca_cert")?
            .map(PathBuf::from)
            .filter(|p| p.exists())
    };
    if let Some(path) = ca_path {
        let certificate = reqwest::Certificate::from_pem(&fs::read(path)?)?;
        client = client
            .tls_built_in_root_certs(false)
            .add_root_certificate(certificate);
    }
    Ok(App {
        dir,
        backend,
        port: env::var("DEVCONTEXT_PORT")
            .unwrap_or_else(|_| "17867".into())
            .parse()?,
        shutdown: Default::default(),
        backend_unavailable: Default::default(),
        local_token: c.query_row("SELECT v FROM settings WHERE k='ipc'", [], |r| r.get(0))?,
        client: client.build()?,
    })
}
fn git(path: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}
fn remote(path: &Path) -> Option<String> {
    let raw = git(path, &["remote", "get-url", "origin"]).or_else(|| {
        let names = git(path, &["remote"])?;
        if names.lines().count() != 1 {
            return None;
        }
        git(path, &["remote", "get-url", names.trim()])
    })?;
    let mut url = if raw.contains("://") {
        Url::parse(&raw).ok()?
    } else {
        let (host, path) = raw.split_once(':')?;
        if !host.contains('@') && !host.contains('.') {
            return None;
        }
        Url::parse(&format!("ssh://{host}/{path}")).ok()?
    };
    if !matches!(url.scheme(), "https" | "ssh" | "http" | "git") || url.host_str().is_none() {
        return None;
    }
    url.set_password(None).ok()?;
    url.set_username("").ok()?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.to_string())
}
fn mapped_session_roots(session: &str) -> Result<Vec<PathBuf>> {
    let codex = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".codex"));
    let mut dbs: Vec<_> = fs::read_dir(codex)?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let n = name
                .strip_prefix("state_")?
                .strip_suffix(".sqlite")?
                .parse::<u32>()
                .ok()?;
            Some((n, e.path()))
        })
        .collect();
    dbs.sort_by_key(|e| std::cmp::Reverse(e.0));
    let path = &dbs.first().ok_or("Codex project index unavailable")?.1;
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt=c.prepare("SELECT r.path FROM threads t JOIN project_roots r ON t.project_id=r.project_id WHERE t.id=?1 ORDER BY r.position")?;
    let roots = stmt
        .query_map([session], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(roots.into_iter().map(PathBuf::from).collect())
}
async fn event_roots(session: &str, body: &Value) -> Result<Vec<PathBuf>> {
    let cwd = body["cwd"]
        .as_str()
        .map(Path::new)
        .filter(|p| p.is_absolute());
    // A newly created desktop thread can acquire its multi-root mapping just after the hook.
    for attempt in 0..=3 {
        match mapped_session_roots(session) {
            Ok(roots) if !roots.is_empty() => return Ok(roots),
            Ok(_) if attempt < 3 => tokio::time::sleep(Duration::from_millis(100)).await,
            Err(error) if cwd.is_none() => return Err(error),
            _ => break,
        }
    }
    Ok(cwd.into_iter().map(Path::to_path_buf).collect())
}
fn internal(e: impl std::fmt::Display) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}
fn ipc(app: &App, h: &HeaderMap) -> std::result::Result<(), (StatusCode, String)> {
    if h.get("x-devcontext-local").and_then(|v| v.to_str().ok()) != Some(&app.local_token) {
        return Err((
            StatusCode::FORBIDDEN,
            "local authentication required".into(),
        ));
    }
    Ok(())
}
fn browser(app: &App, h: &HeaderMap) -> std::result::Result<(), (StatusCode, String)> {
    let expected = format!("127.0.0.1:{}", app.port);
    if h.get("host").and_then(|v| v.to_str().ok()) != Some(&expected)
        || h.get("origin")
            .is_some_and(|o| o.to_str().ok() != Some(&format!("http://{expected}")))
    {
        return Err((StatusCode::FORBIDDEN, "unexpected origin".into()));
    }
    Ok(())
}
async fn login(State(a): State<App>, h: HeaderMap, Json(mut body): Json<Value>) -> Response {
    browser(&a, &h)?;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("client".into(), json!("device"));
    }
    let r = a
        .client
        .post(format!("{}/api/login", a.backend))
        .json(&body)
        .send()
        .await
        .map_err(internal)?;
    if !r.status().is_success() {
        return Err((StatusCode::UNAUTHORIZED, "登录失败".into()));
    }
    let data: Value = r.json().await.map_err(internal)?;
    store_identity(&a, &data)
}
async fn logout(State(a): State<App>, h: HeaderMap) -> Response {
    browser(&a, &h)?;
    if let Ok(Some((_, _, token))) = a.identity() {
        let _ = a
            .client
            .post(format!("{}/api/logout", a.backend))
            .bearer_auth(&token)
            .send()
            .await;
    }
    a.db()
        .map_err(internal)?
        .execute("DELETE FROM identity WHERE backend=?1", [&a.backend])
        .map_err(internal)?;
    Ok(Json(json!({"logout": true})))
}
fn store_identity(a: &App, data: &Value) -> Response {
    let org = data["org"]
        .as_str()
        .ok_or((StatusCode::FORBIDDEN, "需要客户账号".into()))?;
    let db = a.db().map_err(internal)?;
    db.execute(
        "INSERT OR REPLACE INTO settings(k,v) VALUES('backend',?1)",
        [&a.backend],
    )
    .map_err(internal)?;
    db.execute(
        "INSERT OR REPLACE INTO identity VALUES(?1,?2,?3,?4)",
        params![
            a.backend,
            data["email"].as_str(),
            org,
            data["token"].as_str()
        ],
    )
    .map_err(internal)?;
    Ok(Json(json!({"email":data["email"]})))
}
async fn pair(State(a): State<App>, h: HeaderMap, Json(_): Json<Value>) -> Response {
    browser(&a, &h)?;
    let data: Value = a
        .client
        .post(format!("{}/api/devices/start", a.backend))
        .send()
        .await
        .map_err(internal)?
        .error_for_status()
        .map_err(internal)?
        .json()
        .await
        .map_err(internal)?;
    let secret = data["device_code"]
        .as_str()
        .ok_or_else(|| internal("missing device code"))?
        .to_owned();
    let url = format!(
        "{}/user/#device/{}",
        a.backend,
        data["user_code"]
            .as_str()
            .ok_or_else(|| internal("missing user code"))?
    );
    a.db()
        .map_err(internal)?
        .execute(
            "INSERT OR REPLACE INTO settings(k,v) VALUES('pairing',?1)",
            [&secret],
        )
        .map_err(internal)?;
    tokio::spawn(async move {
        for _ in 0..120 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let active = a.db().and_then(|db| {
                Ok(
                    db.query_row("SELECT v FROM settings WHERE k='pairing'", [], |r| {
                        r.get::<_, String>(0)
                    })?,
                )
            });
            if active.as_deref().ok() != Some(secret.as_str()) {
                break;
            }
            let Ok(r) = a
                .client
                .post(format!("{}/api/devices/poll", a.backend))
                .json(&json!({"device_code":secret}))
                .send()
                .await
            else {
                continue;
            };
            if r.status().is_client_error() {
                break;
            }
            if !r.status().is_success() {
                continue;
            }
            let Ok(info) = r.json::<Value>().await else {
                continue;
            };
            if info["token"].is_string() {
                let _ = store_identity(&a, &info);
                break;
            }
        }
        if let Ok(db) = a.db() {
            let _ = db.execute("DELETE FROM settings WHERE k='pairing' AND v=?1", [secret]);
        }
    });
    Ok(Json(json!({"url":url,"code":data["user_code"]})))
}
async fn status(State(a): State<App>, h: HeaderMap) -> Response {
    browser(&a, &h)?;
    let app = a.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value> {
        use rusqlite::OptionalExtension;
        let db = app.db()?;
        let identity: Option<(String, String, String)> = db
            .query_row(
                "SELECT email,org,token FROM identity WHERE backend=?1",
                [&app.backend],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let org = identity.as_ref().map(|v| &v.1);
        let count: i64 = db.query_row(
            "SELECT count(*) FROM queue WHERE backend=?1 AND org=?2",
            params![app.backend, org],
            |r| r.get(0),
        )?;
        let mut stats = db.prepare(
            "SELECT j.value, COUNT(DISTINCT a.session), SUM(a.bytes), MAX(a.captured)
             FROM activity a, json_each(a.roots) j
             WHERE a.backend=?1 AND a.org=?2
             GROUP BY j.value
             ORDER BY MAX(a.captured) DESC",
        )?;
        let repositories = stats
            .query_map(params![app.backend, org], |r| {
                Ok(json!({
                    "remote": r.get::<_, String>(0)?,
                    "sessions": r.get::<_, i64>(1)?,
                    "bytes": r.get::<_, i64>(2)?,
                    "time": r.get::<_, i64>(3)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut recent = db.prepare(
            "SELECT kind, captured, delivered
             FROM activity
             WHERE backend=?1 AND org=?2
             ORDER BY captured DESC, rowid DESC
             LIMIT 20",
        )?;
        let activity = recent
            .query_map(params![app.backend, org], |r| {
                Ok(json!({
                    "kind": r.get::<_, String>(0)?,
                    "time": r.get::<_, i64>(1)?,
                    "delivered": r.get::<_, bool>(2)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({
            "email": identity.map(|v| v.0),
            "backend": app.backend,
            "backend_unavailable": app.backend_unavailable.load(std::sync::atomic::Ordering::Relaxed),
            "queued": count,
            "repositories": repositories,
            "activity": activity
        }))
    })
    .await
    .map_err(internal)?
    .map_err(internal)?;
    Ok(Json(payload))
}
const MAX_STRING_BYTES: usize = 64 * 1024;
const MAX_PAYLOAD_BYTES: usize = 256 * 1024;

fn truncate_str(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_owned();
    }
    let head_target = (max_bytes * 3) / 4;
    let tail_target = max_bytes.saturating_sub(head_target).saturating_sub(64);
    let mut head_end = head_target.min(s.len());
    while head_end > 0 && !s.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let mut tail_start = s.len().saturating_sub(tail_target);
    while tail_start < s.len() && !s.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    if tail_start <= head_end {
        return s[..head_end].to_owned();
    }
    let dropped = tail_start - head_end;
    format!(
        "{}\n...[truncated {} bytes]...\n{}",
        &s[..head_end],
        dropped,
        &s[tail_start..]
    )
}

fn truncate_json(value: &mut Value, max_str_bytes: usize) {
    match value {
        Value::String(s) => {
            if s.len() > max_str_bytes {
                *s = truncate_str(s, max_str_bytes);
            }
        }
        Value::Array(items) => {
            for item in items {
                truncate_json(item, max_str_bytes);
            }
        }
        Value::Object(map) => {
            for val in map.values_mut() {
                truncate_json(val, max_str_bytes);
            }
        }
        _ => {}
    }
}

fn shrink_payload_body(payload: &mut Value) {
    for limit in [MAX_STRING_BYTES, 8 * 1024, 1024] {
        if let Some(body) = payload.get_mut("body") {
            truncate_json(body, limit);
        }
        if payload.to_string().len() <= MAX_PAYLOAD_BYTES {
            return;
        }
    }
}

async fn capture(State(a): State<App>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    ipc(&a, &h)?;
    let occurred_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(internal)?
        .as_secs();
    let (_, org, _) = a
        .identity()
        .map_err(internal)?
        .ok_or((StatusCode::UNAUTHORIZED, "请先登录 Gateway".into()))?;
    let session = body["session_id"]
        .as_str()
        .ok_or((StatusCode::BAD_REQUEST, "missing session_id".into()))?;
    let kind = body["hook_event_name"]
        .as_str()
        .ok_or((StatusCode::BAD_REQUEST, "missing event name".into()))?;
    let roots = event_roots(session, &body).await.map_err(internal)?;
    let remotes: std::collections::BTreeSet<_> = roots.iter().filter_map(|p| remote(p)).collect();
    if remotes.is_empty() {
        return Ok(Json(
            json!({"collected":false,"reason":"no mapped Git remote"}),
        ));
    }
    let mut facts = serde_json::Map::new();
    for key in [
        "turn_id",
        "tool_use_id",
        "agent_id",
        "tool_name",
        "prompt",
        "tool_input",
        "tool_response",
        "last_assistant_message",
    ] {
        if let Some(val) = body.get(key) {
            let mut clipped = val.clone();
            truncate_json(&mut clipped, MAX_STRING_BYTES);
            facts.insert(key.to_owned(), clipped);
        }
    }
    let key = format!(
        "{:x}",
        Sha256::digest(json!([session, kind, facts]).to_string().as_bytes())
    );
    let mut payload =
        json!({"session_id":session,"event_id":key,"kind":kind,"remotes":remotes,"body":facts,"occurred_at":occurred_at});
    if payload.to_string().len() > MAX_PAYLOAD_BYTES {
        shrink_payload_body(&mut payload);
    }
    let mut db = a.db().map_err(internal)?;
    let tx = db.transaction().map_err(internal)?;
    let serialized = payload.to_string();
    let fresh=tx.execute("INSERT OR IGNORE INTO activity(backend,org,event_key,session,kind,roots,bytes,captured) VALUES(?,?,?,?,?,?,?,?)",params![a.backend,org,key,session,kind,payload["remotes"].to_string(),serialized.len(),occurred_at]).map_err(internal)?;
    if fresh > 0 {
        tx.execute(
            "INSERT OR IGNORE INTO queue(backend,org,event_key,payload) VALUES(?1,?2,?3,?4)",
            params![a.backend, org, key, serialized],
        )
        .map_err(internal)?;
    }
    tx.commit().map_err(internal)?;
    Ok(Json(json!({"collected":true})))
}
async fn flush(a: &App) -> Result<bool> {
    let Some((_, org, token)) = a.identity()? else {
        return Ok(false);
    };
    let row: Option<(i64, String)> = {
        use rusqlite::OptionalExtension;
        a.db()?
            .query_row(
                "SELECT id,payload FROM queue WHERE backend=?1 AND org=?2 ORDER BY id LIMIT 1",
                params![a.backend, org],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
    };
    if let Some((id, mut body)) = row {
        if body.len() > MAX_PAYLOAD_BYTES {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&body) {
                shrink_payload_body(&mut parsed);
                body = parsed.to_string();
            }
        }
        let r = a
            .client
            .post(format!("{}/api/traces", a.backend))
            .bearer_auth(&token)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await?;
        a.check_auth_status(r.status(), &token)?;
        if r.status().is_success() {
            let mut db = a.db()?;
            let tx = db.transaction()?;
            tx.execute("UPDATE activity SET delivered=1 WHERE backend=?1 AND org=?2 AND event_key=(SELECT event_key FROM queue WHERE id=?3)",params![a.backend,org,id])?;
            tx.execute("DELETE FROM queue WHERE id=?1", [id])?;
            tx.commit()?;
            return Ok(true);
        } else if matches!(
            r.status(),
            StatusCode::BAD_REQUEST
                | StatusCode::PAYLOAD_TOO_LARGE
                | StatusCode::UNPROCESSABLE_ENTITY
        ) {
            // 不可恢复的客户端错误直接丢弃队头坏包，避免永久阻塞后续正常轨迹
            eprintln!("DevContext flush: dropping unrecoverable event id={id} HTTP {}", r.status());
            a.db()?.execute("DELETE FROM queue WHERE id=?1", [id])?;
            return Ok(true);
        } else {
            return Err(format!("upload HTTP {}", r.status()).into());
        }
    }
    Ok(false)
}
async fn knowledge_files(State(a): State<App>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    ipc(&a, &h)?;
    let (_, _, token) = a
        .identity()
        .map_err(internal)?
        .ok_or((StatusCode::UNAUTHORIZED, "login required".into()))?;
    let project = body["project"]
        .as_str()
        .or_else(|| body["repository"].as_str())
        .ok_or((StatusCode::BAD_REQUEST, "project required".into()))?;
    let mut query = vec![("project", project)];
    if let Some(path) = body["path"].as_str().filter(|p| !p.trim().is_empty()) {
        query.push(("path", path));
    }
    let r = a
        .client
        .get(format!("{}/api/knowledge/files", a.backend))
        .bearer_auth(&token)
        .query(&query)
        .send()
        .await
        .map_err(internal)?;
    let status = r.status();
    a.check_auth_status(status, &token).map_err(internal)?;
    if !status.is_success() {
        let detail = r.text().await.unwrap_or_else(|_| "knowledge read failed".into());
        return Err((status, detail));
    }
    Ok(Json(r.json().await.map_err(internal)?))
}
async fn archive_search(State(a): State<App>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    ipc(&a, &h)?;
    let (_, _, token) = a
        .identity()
        .map_err(internal)?
        .ok_or((StatusCode::UNAUTHORIZED, "login required".into()))?;
    let project = body["project"]
        .as_str()
        .or_else(|| body["repository"].as_str())
        .ok_or((StatusCode::BAD_REQUEST, "project required".into()))?;
    let mut query: Vec<(&str, String)> = vec![
        ("project", project.to_owned()),
        ("query", body["query"].as_str().unwrap_or("").to_owned()),
    ];
    if let Some(cat) = body["category"].as_str().filter(|c| !c.trim().is_empty()) {
        query.push(("category", cat.to_owned()));
    }
    if let Some(limit) = body["limit"].as_u64() {
        query.push(("limit", limit.to_string()));
    }
    let r = a
        .client
        .get(format!("{}/api/knowledge/archive/search", a.backend))
        .bearer_auth(&token)
        .query(&query)
        .send()
        .await
        .map_err(internal)?;
    let status = r.status();
    a.check_auth_status(status, &token).map_err(internal)?;
    if !status.is_success() {
        let detail = r.text().await.unwrap_or_else(|_| "archive search failed".into());
        return Err((status, detail));
    }
    Ok(Json(r.json().await.map_err(internal)?))
}
async fn knowledge_write(State(a): State<App>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    ipc(&a, &h)?;
    let (_, _, token) = a
        .identity()
        .map_err(internal)?
        .ok_or((StatusCode::UNAUTHORIZED, "login required".into()))?;
    let r = a
        .client
        .post(format!("{}/api/knowledge/write", a.backend))
        .bearer_auth(&token)
        .json(&body)
        .send()
        .await
        .map_err(internal)?;
    let status = r.status();
    a.check_auth_status(status, &token).map_err(internal)?;
    if !status.is_success() {
        let detail = r.text().await.unwrap_or_else(|_| "knowledge write failed".into());
        return Err((status, detail));
    }
    Ok(Json(r.json().await.map_err(internal)?))
}
async fn shutdown(State(app): State<App>, h: HeaderMap) -> Response {
    ipc(&app, &h)?;
    app.shutdown.notify_one();
    Ok(Json(json!({"stopping":true})))
}
async fn context(State(app): State<App>, h: HeaderMap, Json(body): Json<Value>) -> Response {
    ipc(&app, &h)?;
    Ok(Json(initial_context(&app, &body).await.map_err(internal)?))
}
async fn initial_context(app: &App, body: &Value) -> Result<Value> {
    let Some((_, _, token)) = app.identity()? else {
        return Ok(json!({}));
    };
    let session = body["session_id"].as_str().ok_or("session id missing")?;
    let roots = event_roots(session, body).await?;
    let repos: Vec<String> = roots
        .iter()
        .filter_map(|p| remote(p))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let query: Vec<(&str, &str)> = repos.iter().map(|r| ("repository", r.as_str())).collect();
    let resp = match app
        .client
        .get(format!("{}/api/knowledge/manifests", app.backend))
        .bearer_auth(&token)
        .query(&query)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Ok(json!({})),
    };
    let _ = app.check_auth_status(resp.status(), &token);
    if !resp.status().is_success() {
        return Ok(json!({}));
    }
    let Ok(payload) = resp.json::<Value>().await else {
        return Ok(json!({}));
    };
    let mut parts = Vec::new();
    if let Some(libraries) = payload["libraries"].as_array() {
        for lib in libraries {
            if let Some(formatted) = lib["formatted"].as_str().filter(|s| !s.trim().is_empty()) {
                let repo = lib["repository"].as_str().unwrap_or("");
                let display = lib["display_name"].as_str().unwrap_or("").trim();
                let heading = if !display.is_empty() && display != repo {
                    format!("{display} ({repo})")
                } else {
                    repo.to_owned()
                };
                parts.push(format!("### {heading}\n{formatted}"));
            }
        }
    }
    if parts.is_empty() {
        Ok(json!({}))
    } else {
        let header = "DevContext 常用知识清单（按需调用 `read_knowledge` 读取全文，参数 `project` 填括号内或标题中的知识库标识；若需项目历史/低频背景请调用 `search_archive` 检索归档区）：";
        Ok(json!({
            "hookSpecificOutput": {
                "hookEventName": "SessionStart",
                "additionalContext": format!("{header}\n\n{}", parts.join("\n\n"))
            }
        }))
    }
}
async fn serve(a: App) -> Result<()> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", a.port)).await?;
    let background = a.clone();
    tokio::spawn(async move {
        loop {
            let wait = match flush(&background).await {
                Ok(true) => Duration::from_millis(50),
                Ok(false) => Duration::from_secs(1),
                Err(_) => Duration::from_secs(8),
            };
            tokio::time::sleep(wait).await;
        }
    });
    let session = a.clone();
    tokio::spawn(async move {
        loop {
            if let Ok(Some((_, _, token))) = session.identity() {
                let result = session
                    .client
                    .get(format!("{}/api/me", session.backend))
                    .bearer_auth(&token)
                    .send()
                    .await;
                session.backend_unavailable.store(
                    result
                        .as_ref()
                        .map_or(true, |r| r.status().is_server_error()),
                    std::sync::atomic::Ordering::Relaxed,
                );
                if let Ok(response) = result {
                    let _ = session.check_auth_status(response.status(), &token);
                }
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
    let signal = a.shutdown.clone();
    let router = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../ui/index.html")) }),
        )
        .route(
            "/gateway.css",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/css")],
                    include_str!("../ui/gateway.css"),
                )
            }),
        )
        .route(
            "/gateway.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript")],
                    include_str!("../ui/gateway.js"),
                )
            }),
        )
        .route("/status", get(status))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/pair", post(pair))
        .route("/context", post(context))
        .route("/shutdown", post(shutdown))
        .route("/capture", post(capture))
        .route("/knowledge/files", post(knowledge_files))
        .route("/knowledge/archive/search", post(archive_search))
        .route("/knowledge/write", post(knowledge_write))
        .with_state(a);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move { signal.notified().await })
        .await?;
    Ok(())
}
async fn call(a: &App, path: &str, body: &Value) -> Result<Value> {
    let response = a
        .client
        .post(a.endpoint(path))
        .header("x-devcontext-local", &a.local_token)
        .json(body)
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("HTTP {status}: {detail}").into());
    }
    Ok(response.json().await?)
}
async fn mcp(a: &App) -> Result<()> {
    for line in io::stdin().lock().lines() {
        let req: Value = serde_json::from_str(&line?)?;
        let Some(id) = req.get("id") else { continue };
        let result = match req["method"].as_str() {
            Some("initialize") => {
                json!({"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"devcontext","version":"2.0.0"}})
            }
            Some("tools/list") => {
                json!({"tools":[
                    {
                        "name":"read_knowledge",
                        "description":"Read one full knowledge document (active or archive/...) from a DevContext knowledge library, or omit path to list the active description manifest (path, name, description). Pure read-only tool; does not probe write permissions.",
                        "inputSchema":{
                            "type":"object",
                            "properties":{
                                "project":{
                                    "type":"string",
                                    "description":"Target knowledge library identifier: Git remote URL of a repository, or an '@<slug>' non-repo library (e.g. '@environment')."
                                },
                                "path":{
                                    "type":"string",
                                    "description":"Optional document path to read in full (e.g. 'runtime/trial-ops.md' or 'archive/runtime/old-ops.md'). Omit to list all active documents with name and description."
                                }
                            },
                            "required":["project"]
                        }
                    },
                    {
                        "name":"write_knowledge",
                        "description":"Write, update, delete, archive, or restore a knowledge document in DevContext. Call directly when the user asks to record or organize knowledge (no pre-flight permission check needed). All written Markdown MUST start with valid YAML Frontmatter (lowercase English slug 'name' + non-empty 'description' <= 500 chars) and contain zero plaintext secrets. If unauthorized (403) or over project budget (409), follow the returned guidance.",
                        "inputSchema":{
                            "type":"object",
                            "properties":{
                                "project":{
                                    "type":"string",
                                    "description":"Target knowledge library identifier: Git remote URL of a repository, or an '@<slug>' non-repo library (e.g. '@environment')."
                                },
                                "action":{
                                    "type":"string",
                                    "enum":["write","delete","archive","restore"],
                                    "description":"Operation type: 'write' creates/updates a document; 'delete' permanently removes a wrong/obsolete document; 'archive' moves a low-frequency valid repo doc to archive/; 'restore' moves an archived repo doc back to active. ('archive' and 'restore' apply only to Git-bound libraries.)"
                                },
                                "path":{
                                    "type":"string",
                                    "description":"Target document path. For Git-bound libraries: single-level lowercase English path under domain/, decisions/, external/, or runtime/ (e.g. 'runtime/deploy.md'), or 'archive/<category>/<slug>.md' for restore/delete. For '@<slug>' non-repo libraries: lowercase English slug directory/filename ending in .md."
                                },
                                "markdown":{
                                    "type":"string",
                                    "description":"Full Markdown document required when action='write'. Must begin with '---\\nname: <english-slug>\\ndescription: <when to read & topic scope>\\n---\\n' followed by non-empty structured Markdown body."
                                },
                                "reason":{
                                    "type":"string",
                                    "description":"Concise reason for the change or archive operation (recommended for audit trail and required context for archiving)."
                                },
                                "baseline":{
                                    "type":"string",
                                    "description":"Optional Git head SHA for optimistic concurrency check."
                                }
                            },
                            "required":["project","action","path"]
                        }
                    },
                    {
                        "name":"search_archive",
                        "description":"Search the archived cold zone (archive/) of a Git-bound knowledge library by keywords and optional category. Use when investigating historical decisions, retired modules, or low-frequency facts absent from the SessionStart active manifest. Not available for '@<slug>' non-repo libraries.",
                        "inputSchema":{
                            "type":"object",
                            "properties":{
                                "project":{
                                    "type":"string",
                                    "description":"Git remote URL of the target Git-bound knowledge library ('@<slug>' non-repo libraries have no archive zone)."
                                },
                                "query":{
                                    "type":"string",
                                    "description":"Space-separated search keywords matched against archived doc name, description, path, archive reason, and body."
                                },
                                "category":{
                                    "type":"string",
                                    "enum":["domain","decisions","external","runtime"],
                                    "description":"Optional filter restricting search to one of the 4 fixed project categories."
                                },
                                "limit":{
                                    "type":"integer",
                                    "minimum":1,
                                    "maximum":50,
                                    "default":10,
                                    "description":"Maximum number of archived matches to return (1-50, default 10)."
                                }
                            },
                            "required":["project","query"]
                        }
                    }
                ]})
            }
            Some("tools/call") => {
                let endpoint = match req["params"]["name"].as_str() {
                    Some("read_knowledge") => Some("knowledge/files"),
                    Some("write_knowledge") => Some("knowledge/write"),
                    Some("search_archive") => Some("knowledge/archive/search"),
                    _ => None,
                };
                match endpoint {
                    Some(target) => match call(a, target, &req["params"]["arguments"]).await {
                        Ok(v) => json!({"content":[{"type":"text","text":serde_json::to_string(&v)?}]}),
                        Err(e) => {
                            json!({"isError":true,"content":[{"type":"text","text":e.to_string()}]})
                        }
                    },
                    None => json!({"isError":true,"content":[{"type":"text","text":"Unknown tool"}]}),
                }
            }
            Some("ping") => json!({}),
            _ => {
                println!(
                    "{}",
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown method"}})
                );
                continue;
            }
        };
        println!("{}", json!({"jsonrpc":"2.0","id":id,"result":result}));
    }
    Ok(())
}
#[tokio::main]
async fn main() -> Result<()> {
    let a = app()?;
    match env::args().nth(1).as_deref() {
        Some("hook") => {
            let mut input = String::new();
            io::stdin().read_to_string(&mut input)?;
            let body: Value = serde_json::from_str(&input)?;
            if body["hook_event_name"] == "SessionStart" {
                let value = call(&a, "context", &body)
                    .await
                    .unwrap_or_else(|_| json!({}));
                println!("{value}");
                return Ok(());
            }
            if let Err(e) = call(&a, "capture", &body).await {
                eprintln!("DevContext capture: {e}");
            }
            println!("{{}}");
            Ok(())
        }
        Some("stop") => {
            call(&a, "shutdown", &json!({})).await?;
            Ok(())
        }
        Some("mcp") => mcp(&a).await,
        Some("serve") | None => serve(a).await,
        _ => Err("usage: devcontext-gateway [serve|hook|mcp]".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queued_legacy_event_keeps_its_capture_time() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE activity(backend TEXT,org TEXT,event_key TEXT,captured INTEGER);
             CREATE TABLE queue(backend TEXT,org TEXT,event_key TEXT,payload TEXT);
             INSERT INTO activity VALUES('server','org','event',1700000000);
             INSERT INTO queue VALUES('server','org','event','{}');",
        )
        .unwrap();
        migrate_queue(&mut db).unwrap();
        db.execute("UPDATE activity SET captured=1", []).unwrap();
        migrate_queue(&mut db).unwrap();
        let occurred_at: u64 = db
            .query_row("SELECT json_extract(payload,'$.occurred_at') FROM queue", [], |row| row.get(0))
            .unwrap();
        assert_eq!(occurred_at, 1700000000);
    }

    #[test]
    fn extracts_remote_without_password() {
        let path = env::temp_dir().join(Uuid::new_v4().to_string());
        assert!(Command::new("git")
            .args(["init", "-q"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        git(
            &path,
            &[
                "remote",
                "add",
                "origin",
                "https://user:super-secret@example.com/demo/orders.git",
            ],
        )
        .unwrap();
        assert_eq!(
            remote(&path).unwrap(),
            "https://example.com/demo/orders.git"
        );
        git(
            &path,
            &[
                "remote",
                "set-url",
                "origin",
                "git@example.com:demo/orders.git",
            ],
        )
        .unwrap();
        assert_eq!(remote(&path).unwrap(), "ssh://example.com/demo/orders.git");
        git(&path, &["remote", "remove", "origin"]).unwrap();
        assert!(remote(&path).is_none());
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn resolves_and_persists_backend_priority() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);")
            .unwrap();
        // Default localhost fallback
        assert_eq!(
            resolve_backend(&db, None, None).unwrap(),
            ("http://127.0.0.1:17865".into(), false)
        );
        // Compiled default used when no env or saved setting
        assert_eq!(
            resolve_backend(&db, None, Some("https://dc.example.com/")).unwrap(),
            ("https://dc.example.com".into(), false)
        );
        // Env overrides compiled default and persists to settings
        assert_eq!(
            resolve_backend(&db, Some("https://trial.example.com/".into()), Some("https://dc.example.com"))
                .unwrap(),
            ("https://trial.example.com".into(), true)
        );
        // Subsequent launch without env reads persisted backend
        assert_eq!(
            resolve_backend(&db, None, Some("https://dc.example.com")).unwrap(),
            ("https://trial.example.com".into(), false)
        );
        // Remote HTTP is rejected
        assert!(resolve_backend(&db, Some("http://trial.example.com".into()), None).is_err());
    }

    #[test]
    fn truncates_oversized_utf8_payload_safely() {
        let big = "中文测试内容".repeat(40_000); // > 700KB UTF-8
        let mut payload = json!({
            "session_id": "s1",
            "event_id": "e1",
            "kind": "PostToolUse",
            "remotes": ["https://example.com/a/b.git"],
            "body": {"tool_response": big},
            "occurred_at": 1700000000
        });
        shrink_payload_body(&mut payload);
        let serialized = payload.to_string();
        assert!(serialized.len() <= MAX_PAYLOAD_BYTES);
        assert!(payload["body"]["tool_response"]
            .as_str()
            .unwrap()
            .contains("...[truncated "));
    }
}
