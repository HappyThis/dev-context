const el = id => document.getElementById(id);
const native = window.__TAURI__?.core;
if (native) {
  document.body.classList.add("desktop");
  if (/Mac/.test(navigator.platform)) document.body.classList.add("mac");
}

function showSection() {
  const activity = location.hash === "#activity";
  document.querySelector("#repo-panel").hidden = activity;
  document.querySelector("#activity-panel").hidden = !activity;
  document.querySelector("#title").textContent = activity ? "最近活动" : "仓库采集";
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === (activity ? "#activity" : "#repositories")) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", showSection);
showSection();
let pairing = null;
let passwordMode = false;
function showAuthMethod() {
  el("connect-view").hidden = passwordMode || Boolean(pairing);
  el("pair-view").hidden = passwordMode || !pairing;
  el("credentials").hidden = !passwordMode;
  el("method").textContent = passwordMode ? "返回工作台授权" : "使用邮箱和密码";
  el("method").setAttribute("aria-expanded", String(passwordMode));
}
el("method").onclick = () => {
  passwordMode = !passwordMode;
  el("auth-error").textContent = "";
  if (!passwordMode) el("credentials").reset();
  showAuthMethod();
  if (passwordMode) el("credentials").elements.email.focus();
};
async function startPairing() {
  el("pair").disabled = el("renew").disabled = true;
  el("auth-error").textContent = "";
  try {
    let device;
    if (native) device = await native.invoke("pair_device");
    else {
      const response = await fetch("/pair", { method:"POST", headers:{"Content-Type":"application/json"}, body:"{}" });
      if (!response.ok) throw Error("pairing failed");
      device = await response.json();
    }
    const url = new URL(device.url);
    if (!["http:", "https:"].includes(url.protocol)) throw Error("invalid authorization URL");
    pairing = {expires:Date.now() + 600000};
    el("device-code").textContent = device.code;
    el("pair-hint").textContent = native && device.opened
      ? "请在已打开的浏览器中核对设备码，确认授权。"
      : "打开客户工作台，核对下方设备码并确认授权。";
    el("reopen").hidden = !native;
    el("web-confirm").hidden = Boolean(native);
    el("web-confirm").href = url.href;
    showAuthMethod();
  } catch {
    el("auth-error").textContent = "无法申请设备授权，请检查后端连接后重试。";
  } finally {
    el("pair").disabled = el("renew").disabled = false;
  }
}
el("pair").onclick = el("renew").onclick = startPairing;
el("reopen").onclick = async () => {
  try {
    await native.invoke("reopen_authorization");
    el("auth-error").textContent = "";
  } catch {
    el("auth-error").textContent = "无法打开默认浏览器，可使用邮箱和密码登录。";
  }
};
const eventLabels = new Map([
  ["UserPromptSubmit", "用户提问"],
  ["PostToolUse", "工具调用"],
  ["Stop", "回复完成"],
  ["SessionStart", "会话开始"],
]);
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
  minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const renderedRows = new Map();
function renderRows(id, rows, columns, empty) {
  const body = document.getElementById(id);
  const signature = JSON.stringify(rows);
  if (renderedRows.get(id) === signature) return;
  renderedRows.set(id, signature);
  body.closest("table").tHead.hidden = !rows.length;
  body.replaceChildren();
  const labels = Array.from(body.closest("table").tHead.rows[0].cells, th => th.textContent);
  for (const values of rows) {
    const row = body.insertRow();
    values.forEach((value, index) => {
      const cell = row.insertCell();
      if (index) cell.dataset.field = labels[index];
      if (id === "repos" && index === 0) {
        const name = document.createElement("strong"), remote = document.createElement("small");
        name.textContent = value.replace(/\/?(?:\.git)?$/, "").split(/[/:]/).pop() || value;
        remote.textContent = value;
        cell.className = "repository";
        cell.append(name, remote);
      } else if (id === "events" && index === 1) {
        cell.textContent = eventLabels.get(value) || value;
        cell.title = value;
      } else if (id === "events" && index === 2) {
        const status = document.createElement("span");
        status.className = value === "已送达" ? "delivery delivered" : "delivery waiting";
        status.textContent = value;
        cell.append(status);
      } else cell.textContent = value;
    });
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns;
    cell.className = "empty";
    const title = document.createElement("strong");
    title.textContent = empty;
    cell.append(title);
    if (id === "repos") {
      const hint = document.createElement("small");
      hint.textContent = "在带有 Git 远程地址的项目中使用 Codex 后，采集记录会出现在这里。";
      cell.append(hint);
    }
  }
}
function size(bytes) {
  if (bytes < 1024) return bytes + " B";
  const unit = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return Number((bytes / 1024 ** unit).toFixed(1)) + " " + ["B", "KB", "MB", "GB"][unit];
}
async function refresh() {
  const s = window.__TAURI__
    ? await window.__TAURI__.core.invoke("status")
    : await (await fetch("/status")).json();
  document.querySelector("#state").textContent = s.email || "待登录";
  document.querySelector("#warning").textContent = s.email && s.backend_unavailable ? "暂时无法连接分析后端，本机将保留待上报事件。" : "";
  document.querySelector("#queue").textContent = s.queued ? s.queued + " 条待上报" : "";
  el("boot").hidden = true;
  el("auth").hidden = Boolean(s.email);
  el("workspace").hidden = !s.email;
  document.body.classList.toggle("connected", Boolean(s.email));
  if (s.email) {
    pairing = null;
    passwordMode = false;
    el("credentials").reset();
    el("auth-error").textContent = "";
  } else if (pairing && Date.now() >= pairing.expires) {
    pairing = null;
    el("auth-error").textContent = "设备码已过期，请重新连接。";
  }
  showAuthMethod();
  const timestamp = t => timeFormat.format(t * 1000);
  renderRows("repos", s.repositories.map(r => [r.remote, r.sessions, size(r.bytes), timestamp(r.time)]), 4, "暂无仓库采集记录");
  renderRows("events", s.activity.map(e => [timestamp(e.time), e.kind, e.delivered ? "已送达" : "待上报"]), 3, "暂无活动记录");
}
document.querySelector("form").onsubmit = async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const submit = form.querySelector("button");
  if (submit.disabled) return;
  submit.disabled = true;
  el("auth-error").textContent = "";
  const credentials = Object.fromEntries(new FormData(form));
  try {
    if (window.__TAURI__)
      await window.__TAURI__.core.invoke("login", credentials);
    else if (
      !(
        await fetch("/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(credentials),
        })
      ).ok
    )
      throw Error("登录失败");
    form.reset();
    await refresh();
  } catch (error) {
    el("auth-error").textContent = "登录失败，请核对账号、密码和后端连接。";
  } finally {
    submit.disabled = false;
  }
};
const update = document.querySelector("#update");
let version = null;
if (window.__TAURI__) {
  el("utility").hidden = false;
  update.onclick = async () => {
    update.disabled = true;
    try {
      if (version)
        await window.__TAURI__.core.invoke("install_update", { version });
      else {
        version = await window.__TAURI__.core.invoke("check_update");
        document.querySelector("#result").textContent = version
          ? "发现新版本 " + version
          : "已是最新版本";
        if (version) update.textContent = "更新并重启";
      }
    } catch (error) {
      document.querySelector("#result").textContent = String(error);
      version = null;
      update.textContent = "检查更新";
    } finally {
      update.disabled = false;
    }
  };
}
async function poll() {
  try { await refresh(); } catch {
    document.querySelector("#state").textContent = "正在连接本机 Gateway…";
    document.querySelector("#warning").textContent = "本机 Gateway 未响应，正在重试。";
  } finally { setTimeout(poll, 5000); }
}
poll();
