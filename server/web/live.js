"use strict";
const $ = (id) => document.getElementById(id);
const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const admin = location.pathname.startsWith("/admin");
const link = (id, tab = "knowledge") => "#project/" + id + "/" + tab;
let me,
  activeOrg,
  latestView = 0,
  stream,
  noticeTimer;
function notice(text) {
  $("notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("notice").textContent = ""), 5000);
}
async function api(path, method = "GET", body) {
  const response = await fetch("/api" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/login") {
      me = null;
      render();
    }
    throw Error(
      typeof result.detail === "string"
        ? result.detail
        : "请求失败 · " + response.status,
    );
  }
  return result;
}
function button(text, act, primary = false) {
  return `<button class="btn ${primary ? "primary" : ""}" data-act="${act}">${text}</button>`;
}
function formFields(fields) {
  return fields
    .map(
      ([name, label, type]) =>
        `<label>${label}<input name="${name}" type="${type || "text"}" ${name === "passwordOptional" ? "" : "required"}></label>`,
    )
    .join("");
}
function ask(title, fields, handler) {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${formFields(fields)}<p role="alert"></p><div class="actions"><button class="btn" type="button">取消</button><button class="btn primary">提交</button></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector("input").focus();
  dialog.onclose = () => dialog.remove();
  dialog.querySelector("[type=button]").onclick = () => dialog.close();
  dialog.querySelector("form").onsubmit = async (event) => {
    event.preventDefault();
    const submit = dialog.querySelector(".primary");
    submit.disabled = true;
    try {
      await handler(Object.fromEntries(new FormData(event.target)));
      dialog.close();
      await render();
    } catch (e) {
      dialog.querySelector("[role=alert]").textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  };
}
function showSecret(value) {
  const d = document.createElement("dialog");
  d.innerHTML =
    '<h2>初始密码</h2><p>复制后交给客户，关闭后无法再查看。</p><input readonly aria-label="初始密码"><button class="btn">完成</button>';
  document.body.append(d);
  d.querySelector("input").value = value;
  d.querySelector("button").onclick = () => d.close();
  d.onclose = () => d.remove();
  d.showModal();
  d.querySelector("input").select();
}
function markdown(text) {
  const out = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    const m = line.match(/^(#{1,3}) (.*)$/);
    const el = document.createElement(m ? "h" + (m[1].length + 1) : "p");
    el.textContent = m ? m[2] : line;
    if (line) out.append(el);
  }
  return out;
}
function loginView() {
  $("title").textContent = admin ? "平台管理员登录" : "客户登录";
  $("main").innerHTML = `<form id="login" class="login">${formFields([
    ["email", "邮箱", "email"],
    ["password", "密码", "password"],
  ])}<button class="btn primary">登录</button></form>`;
  $("login").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/login", "POST", Object.fromEntries(new FormData(e.target)));
      me = await api("/me");
      if (
        !admin &&
        !location.hash &&
        !localStorage.getItem("dc.live.onboarded." + me.id)
      ) {
        localStorage.setItem("dc.live.onboarded." + me.id, "1");
        location.hash = "setup";
      }
      render();
    } catch (error) {
      notice(error.message);
    }
  };
}
function tree(paths, prefix = "") {
  const dirs = new Map(),
    leaves = [];
  for (const path of paths) {
    const rest = path.slice(prefix.length),
      slash = rest.indexOf("/");
    if (slash < 0) {
      leaves.push(path);
      continue;
    }
    const dir = rest.slice(0, slash);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(path);
  }
  return (
    leaves
      .map(
        (path) =>
          `<a class="tree-link" ${path === activeFile ? 'aria-current="page"' : ""} href="${link(currentId)}/${encodeURIComponent(path)}">${esc(path.slice(prefix.length))}</a>`,
      )
      .join("") +
    [...dirs]
      .map(
        ([dir, group]) =>
          `<details open><summary>${esc(dir)}</summary>${tree(group, prefix + dir + "/")}</details>`,
      )
      .join("")
  );
}
let report,
  files = {},
  head = "",
  currentId = "",
  activeFile = "";
const draftKey = () =>
  JSON.stringify(["devcontext.live.draft", me.id, currentId, activeFile]);
function getDraft() {
  return (
    JSON.parse(sessionStorage.getItem(draftKey()) || "null") || {
      base: head,
      text: files[activeFile] || "",
    }
  );
}
function storeDraft(d) {
  sessionStorage.setItem(draftKey(), JSON.stringify(d));
}
async function render() {
  const view = ++latestView;
  stream?.close();
  stream = null;
  $("product").textContent = admin ? "平台管理后台" : "客户工作台";
  $("identity").textContent = me?.email || "";
  $("nav").replaceChildren();
  if (!me) {
    loginView();
    return;
  }
  if (admin === Boolean(me.org)) {
    $("main").innerHTML =
      "<p>请使用与此工作台对应的账号。</p>" + button("退出", "logout");
    return;
  }
  try {
    const parts = location.hash.slice(1).split("/"),
      area = parts[0];
    currentId = parts[1] || "";
    $("nav").innerHTML = (
      admin
        ? [["orgs", "组织与账号"]]
        : [
            ["projects", "变更审批"],
            ["setup", "接入指南"],
            ["account", "我的账号"],
          ]
    )
      .map(
        ([key, text]) =>
          `<a href="#${key}" ${key === area || !area || (key === "projects" && area === "project") ? 'aria-current="page"' : ""}>${text}</a>`,
      )
      .join("");
    if (!admin && area === "setup") {
      $("title").textContent = "接入指南";
      $("main").innerHTML =
        `<section class="sheet"><h2>连接本机 Codex</h2><p>在开发电脑上的 Codex 中执行以下安装提示词，完成后到 Gateway 核对设备码并授权。</p>
      <textarea id="install-prompt" rows="5" readonly></textarea><div class="actions">${button("复制提示词", "copyInstall", true)}<a href="http://127.0.0.1:17867/">打开本机 Gateway</a></div></section>`;
      $("install-prompt").value =
        "请从 https://github.com/HappyThis/dev-context 获取 DevContext，核对官方 Release；如未发布适合本机的安装包，请按 README 从源码构建 Gateway。用 scripts/install_plugin.py 安装 Codex 插件，启动 Gateway，让我在浏览器核对设备码并授权，然后验证 MCP 与 Hooks。";
      return;
    }
    if (!admin && area === "device") {
      $("title").textContent = "授权本机 Gateway";
      $("main").innerHTML =
        `<section class="sheet"><h2>确认设备码</h2><p class="result">${esc(parts[1])}</p><p>请核对 Gateway 显示的设备码，再授权这台电脑为当前组织上报轨迹和检索知识。</p>${button("确认授权", "pairDevice", true)}</section>`;
      return;
    }
    if (admin) {
      const os = await api("/orgs");
      if (view !== latestView) return;
      activeOrg = os.find((o) => o.id === activeOrg)?.id || os[0]?.id;
      const [users, libraries] = activeOrg
        ? await Promise.all([
            api("/orgs/" + activeOrg + "/accounts"),
            api("/orgs/" + activeOrg + "/libraries"),
          ])
        : [[], []];
      if (view !== latestView) return;
      $("title").textContent = "组织与账号";
      $("main").innerHTML =
        `<div class="bar"><select id="org" aria-label="组织">${os.map((o) => `<option value="${o.id}" ${o.id === activeOrg ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select>${button("新建组织", "newOrg")}</div><section class="sheet"><div class="headrow"><h2>客户账号</h2>${activeOrg ? button("添加客户", "newUser", true) : ""}</div>${users.map((u) => `<div class="bar sheet"><span>${esc(u.email)}</span>${button(u.enabled ? "停用" : "启用", "status/" + u.id + "/" + !u.enabled)}</div>`).join("")}</section>${button("退出", "logout")}`;
      if (libraries.length && users.length) {
        const block = document.createElement("section");
        block.className = "sheet";
        block.innerHTML =
          '<h2>知识库审批人</h2><p class="scope">未指定时，本组织成员均可审批。</p>' +
          libraries
            .map(
              (lib) =>
                `<details><summary>${esc(lib.remote)}</summary><form data-library="${lib.id}">${users.map((u) => `<label><input type="checkbox" name="account" value="${u.id}" ${lib.reviewers.includes(u.id) ? "checked" : ""}>${esc(u.email)}</label>`).join("")}<button class="btn">保存审批人</button></form></details>`,
            )
            .join("");
        block.onsubmit = async (event) => {
          event.preventDefault();
          try {
            await api(
              "/orgs/" +
                activeOrg +
                "/projects/" +
                event.target.dataset.library +
                "/reviewers",
              "PUT",
              { accounts: new FormData(event.target).getAll("account") },
            );
            notice("审批人已保存");
          } catch (error) {
            notice(error.message);
          }
        };
        $("main").append(block);
      }
      return;
    }
    if (area === "account") {
      $("title").textContent = "我的账号";
      $("main").innerHTML =
        `<section class="sheet">${esc(me.email)}<div class="actions">${button("修改密码", "password")}${button("退出", "logout")}</div></section>`;
      return;
    }
    const list = await api("/projects");
    if (view !== latestView) return;
    const p = list.find((x) => x.id === currentId);
    if (!p) {
      $("title").textContent = "变更审批";
      $("main").innerHTML =
        `<section class="sheet list">${list.map((x) => `<a href="${link(x.id, x.pending ? "report" : "knowledge")}"><b>${esc(x.remote)}</b>${x.pending ? `<span class="badge">${x.pending}</span>` : "›"}</a>`).join("") || "还没有关联项目。请先在 Gateway 登录并接入 Codex。"}</section>`;
      return;
    }
    const review = parts[2] === "report";
    $("title").textContent = p.remote;
    const top = `<div class="bar"><nav class="tabs"><a class="back" href="#projects">‹ 项目</a><a href="${link(p.id, "report")}" ${review ? 'aria-current="page"' : ""}>变更审批</a><a href="${link(p.id)}" ${!review ? 'aria-current="page"' : ""}>项目知识</a></nav>${review ? "" : button("立即分析", "analyze")}</div>`;
    if (review) {
      const r = p.current_run ? await api("/runs/" + p.current_run) : null;
      if (view !== latestView) return;
      report = r;
      const done = r?.status === "approved",
        items = r?.suggestions || [];
      const draft = JSON.parse(
        sessionStorage.getItem("review." + r?.id) || "[]",
      );
      $("main").innerHTML =
        top +
        `<section class="sheet">${items.map((s, i) => `<label class="suggestion"><input type="checkbox" data-choice="${i}" ${(done ? r.accepted : draft).includes(i) ? "checked" : ""} ${done || !p.can_approve ? "disabled" : ""}> <b>${esc(s.title)}</b><p>${esc(s.reason)}</p><small>${esc(s.path)}</small><details><summary>依据</summary><blockquote>${esc(s.quote)}</blockquote></details></label>`).join("") || "当前没有待审批的知识变更。"}${r && !done && p.can_approve ? `<div class="actions"><span>提交后未勾选项视为反对。</span>${button("提交审批", "approve", true)}</div>` : ""}</section>`;
      return;
    }
    const [k, ch] = await Promise.all([
      api("/projects/" + p.id + "/knowledge"),
      api("/projects/" + p.id + "/chat"),
    ]);
    if (view !== latestView) return;
    files = k.files;
    head = k.head;
    const requested = decodeURIComponent(parts[3] || "index.md");
    activeFile = requested;
    const d = getDraft();
    $("main").innerHTML =
      top +
      `<div class="workspace"><section class="filepane"><div class="bar"><strong>${esc(activeFile)}</strong>${button("新建文件", "newFile")}</div><div class="file-workspace"><nav class="tree" aria-label="文件目录">${tree([...new Set(["index.md", ...Object.keys(files)])].sort())}</nav><div><article id="preview" class="document">${esc(d.text || "暂无知识正文。")}</article><textarea id="draft" aria-label="Markdown 编辑器" hidden></textarea><div class="actions">${button("编辑", "edit")}${button("保存", "save", true)}</div></div></div></section><section class="chatpane"><h2>Agent 对话</h2>${ch.map((x) => `<p><b>你</b> · ${esc(x.request.path)}<br>${esc(x.request.message)}</p><p><b>Agent</b><br>${esc(x.reply?.message || x.status)}</p>`).join("")}<label>当前文件 · ${esc(activeFile)}<textarea id="message" rows="3"></textarea></label>${button("发送", "chat", true)}<p id="progress" role="status"></p></section></div>`;
    $("draft").value = d.text;
    $("preview").replaceChildren(markdown(d.text || "暂无知识正文。"));
    const pending = ch.findLast((x) =>
      ["running", "queued"].includes(x.status),
    );
    if (pending) watch(pending.id, true);
    else if (p.active_run) watch(p.active_run, false);
  } catch (e) {
    notice(e.message);
  }
}
function watch(id, chat) {
  stream?.close();
  const source = new EventSource("/api/runs/" + id + "/stream");
  stream = source;
  const project = currentId;
  source.onmessage = (e) => {
    if ($("progress"))
      $("progress").textContent =
        "处理中 · " + (JSON.parse(e.data).action || JSON.parse(e.data).type);
  };
  source.addEventListener("end", async () => {
    source.close();
    try {
      const run = await api("/runs/" + id);
      if (currentId !== project) return;
      if (
        run.status === "completed" &&
        chat &&
        typeof run.reply?.markdown === "string"
      ) {
        const key = JSON.stringify([
          "devcontext.live.draft",
          me.id,
          project,
          run.request.path,
        ]);
        const draft = JSON.parse(sessionStorage.getItem(key) || "null") || {
          base: run.baseline,
          text: run.request.markdown,
        };
        if (
          draft.text === run.request.markdown &&
          draft.base === run.baseline
        ) {
          draft.text = run.reply.markdown;
          sessionStorage.setItem(key, JSON.stringify(draft));
        } else notice("当前草稿已变，模型建议已保存在项目对话记录。");
      }
      if (!chat && run.status === "ready")
        location.hash = link(project, "report");
      else await render();
      if (run.status === "failed") notice("任务失败，请检查运行记录");
    } catch (e) {
      notice(e.message);
    }
  });
}
document.addEventListener("change", (e) => {
  if (e.target.id === "org") {
    activeOrg = e.target.value;
    render();
  }

  if (e.target.dataset.choice)
    sessionStorage.setItem(
      "review." + report.id,
      JSON.stringify(
        [...document.querySelectorAll("[data-choice]:checked")].map((x) =>
          Number(x.dataset.choice),
        ),
      ),
    );
});
document.addEventListener("input", (e) => {
  if (e.target.id === "draft")
    storeDraft({ ...getDraft(), text: e.target.value });
});
document.addEventListener("click", async (e) => {
  const a = e.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  try {
    if (a === "copyInstall") {
      const input = $("install-prompt");
      try {
        await navigator.clipboard.writeText(input.value);
        notice("已复制");
      } catch {
        input.focus();
        input.select();
        notice("已选中提示词，可手动复制");
      }
      return;
    }
    if (a === "pairDevice") {
      await api("/devices/authorize", "POST", {
        user_code: location.hash.split("/")[1],
      });
      $("main").innerHTML =
        '<section class="sheet">已授权，可以返回 Gateway。</section>';
      return;
    }
    if (a === "logout") {
      await api("/logout", "POST");
      me = null;
      render();
      return;
    }
    if (a === "newOrg")
      ask("新建组织", [["name", "组织名称"]], (v) => api("/orgs", "POST", v));
    if (a === "newUser")
      ask(
        "添加客户",
        [
          ["email", "登录邮箱", "email"],
          ["passwordOptional", "初始密码（留空自动生成）", "password"],
        ],
        async (v) => {
          const r = await api("/orgs/" + activeOrg + "/accounts", "POST", {
            email: v.email,
            password: v.passwordOptional || null,
          });
          showSecret(r.initial_password);
        },
      );
    if (a.startsWith("status/")) {
      const [, id, flag] = a.split("/");
      await api(
        "/orgs/" + activeOrg + "/accounts/" + id + "?enabled=" + flag,
        "PUT",
      );
      render();
    }
    if (a === "password")
      ask(
        "修改密码",
        [
          ["current", "当前密码", "password"],
          ["new", "新密码", "password"],
        ],
        (v) => api("/password", "POST", v),
      );
    if (a === "approve") {
      await api("/runs/" + report.id + "/approve", "POST", {
        accepted: [...document.querySelectorAll("[data-choice]:checked")].map(
          (x) => Number(x.dataset.choice),
        ),
      });
      render();
    }
    if (a === "analyze") {
      const r = await api("/projects/" + currentId + "/analyze", "POST");
      notice("已创建分析任务");
      watch(r.id, false);
    }
    if (a === "chat") {
      const message = $("message").value.trim();
      if (!message) return;
      const r = await api("/projects/" + currentId + "/chat", "POST", {
        baseline: getDraft().base,
        path: activeFile,
        markdown: getDraft().text,
        message,
      });
      watch(r.id, true);
      $("message").value = "";
    }
    if (a === "edit") {
      $("draft").hidden = !$("draft").hidden;
      $("preview").hidden = !$("draft").hidden;
      $("preview").replaceChildren(markdown(getDraft().text));
      if (!$("draft").hidden) $("draft").focus();
    }
    if (a === "save") {
      await api("/projects/" + currentId + "/file", "PUT", {
        baseline: getDraft().base,
        path: activeFile,
        markdown: getDraft().text,
      });
      sessionStorage.removeItem(draftKey());
      render();
    }
    if (a === "newFile")
      ask("新建文件", [["path", "文件路径"]], async (v) => {
        if (Object.hasOwn(files, v.path)) throw Error("文件已存在");
        await api("/projects/" + currentId + "/file", "PUT", {
          baseline: head,
          path: v.path,
          markdown: "# " + v.path.split("/").pop() + "\n",
        });
        location.hash = link(currentId) + "/" + encodeURIComponent(v.path);
      });
  } catch (err) {
    notice(err.message);
  }
});
window.addEventListener("hashchange", render);
api("/me")
  .then((account) => {
    me = account;
  })
  .catch(() => {})
  .finally(render);
