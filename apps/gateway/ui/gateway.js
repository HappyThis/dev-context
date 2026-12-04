document.querySelector("#pair").onclick = async () => {
  const target = document.querySelector("#pair-info");
  try {
    const data = window.__TAURI__
      ? await window.__TAURI__.core.invoke("pair_device")
      : await (
          await fetch("/pair", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          })
        ).json();
    const url = new URL(data.url);
    if (!["https:", "http:"].includes(url.protocol))
      throw Error("无效的设备授权地址");
    target.replaceChildren("设备码 " + data.code + " · ");
    if (window.__TAURI__) {
      target.append("在浏览器中打开 " + url.href);
    } else {
      const a = document.createElement("a");
      a.href = url.href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "在浏览器确认";
      target.append(a);
    }
  } catch (e) {
    target.textContent = "无法申请设备授权，请检查后端连接。";
  }
};
async function refresh() {
  let s = window.__TAURI__
    ? await window.__TAURI__.core.invoke("status")
    : await (await fetch("/status")).json();
  document.querySelector("#state").textContent =
    (s.email || "待登录") + " · 待上报事件 " + s.queued;
  const list = (id, rows) => {
    let target = document.getElementById(id);
    target.replaceChildren(
      ...rows.map((text) => {
        const row = document.createElement("p");
        row.textContent = text;
        return row;
      }),
    );
    if (!rows.length) target.textContent = "暂无记录";
  };
  list(
    "repos",
    s.repositories.map(
      (r) =>
        r.remote +
        " · " +
        r.sessions +
        " 条轨迹 · " +
        r.bytes +
        " B · " +
        new Date(r.time * 1000).toLocaleString(),
    ),
  );
  list(
    "events",
    s.activity.map(
      (e) =>
        new Date(e.time * 1000).toLocaleTimeString() +
        " · " +
        e.kind +
        " · " +
        (e.delivered ? "已送达" : "待上报"),
    ),
  );
  document.querySelector("form").hidden = Boolean(s.email);
  document.querySelector("#pair").hidden = Boolean(s.email);
  if (s.email) document.querySelector("#pair-info").replaceChildren();
}
document.querySelector("form").onsubmit = async (e) => {
  e.preventDefault();
  const credentials = Object.fromEntries(new FormData(e.target));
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
    document.querySelector("#result").textContent = "已授权";
    e.target.password.value = "";
    await refresh();
  } catch (error) {
    document.querySelector("#result").textContent = "登录失败";
  }
};
const update = document.querySelector("#update");
let version = null;
if (window.__TAURI__) {
  update.hidden = false;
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
function poll() {
  refresh().catch(() => {
    document.querySelector("#state").textContent = "正在连接本机 Gateway…";
  });
}
poll();
setInterval(poll, 5000);
