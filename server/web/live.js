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
  noticeTimer,
  displayedAccess;
function notice(text) {
  $("notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("notice").textContent = ""), 5000);
}
async function api(path, method = "GET", body) {
  const response = await fetch("/api" + path, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/login") {
      me = null;
      render();
    }
    const error = Error(
      typeof result.detail === "string"
        ? result.detail
        : "请求失败 · " + response.status,
    );
    error.status = response.status;
    throw error;
  }
  return result;
}
function button(text, act, primary = false) {
  return `<button class="btn ${primary ? "primary" : ""}" data-act="${act}">${text}</button>`;
}
function libraryLabel(remote, pending = 0) {
  const parts = projectName(remote).split("/");
  const name = parts.pop();
  return `<span class="library-cell"><i class="library-icon" aria-hidden="true"></i>
    <span><span class="library-name"><strong>${esc(name)}</strong>${pending ? `<span class="review-count" aria-hidden="true" title="${esc(pending)} 条待审批">${esc(pending)}</span>` : ""}</span>${parts.length ? `<small>${esc(parts.join("/"))}</small>` : ""}</span></span>`;
}

function detailHeading(name, href, label, context = "") {
  $("title").textContent = name;
  $("heading-context").textContent = context;
  const back = $("detail-back");
  back.href = href;
  back.setAttribute("aria-label", label);
  back.title = label;
  back.hidden = false;
}

const accessLabels = {none:"无访问", read:"只读知识", review:"审阅变更", approve:"审批发布"};

function permissionNote(title, message) {
  return `<section class="permission-note" role="status"><h2>${esc(title)}</h2><p>${esc(message)}</p></section>`;
}
function reviewerList(org, libraries, users) {
  const section = document.createElement("section");
  section.className = "sheet account-sheet";
  section.setAttribute("aria-labelledby", "reviewers-heading");
  const rows = libraries.map(lib => {
    const assigned = new Set(lib.reviewers);
    const members = users.filter(u => assigned.has(u.id));
    const names = members.map(u => `<li class="assignee">${esc(u.email)}${u.enabled ? "" : "（已停用）"}</li>`).join("");
    const action = "管理权限";
    return `<tr>
      <td><a class="library-open" href="#library/${org}/${lib.id}" aria-label="查看内容 · ${esc(projectName(lib.remote))}">${libraryLabel(lib.remote)}</a></td>
      <td>${names ? `<ul class="reviewer-names">${names}</ul>` : '<span class="no-reviewer">待指派</span>'}</td>
      <td><button class="btn assign-action" data-library="${esc(lib.id)}" aria-label="${action} · ${esc(projectName(lib.remote))}">${action}</button></td>
    </tr>`;
  });
  section.innerHTML = `<div class="headrow"><h2 id="reviewers-heading">组织知识库</h2></div>
    ${rows.length ? `<div class="table-scroll" role="region" aria-label="知识库列表" ${rows.length > 8 ? 'tabindex="0"' : ""}><table class="accounts reviewer-table" aria-labelledby="reviewers-heading">
      <thead><tr><th scope="col">知识库</th><th scope="col">当前审批人</th><th scope="col">操作</th></tr></thead>
      <tbody>${rows.join("")}</tbody></table></div>` : '<p class="empty">此组织还没有知识库。</p>'}`;
  section.onclick = event => {
    const trigger = event.target.closest("button[data-library]");
    if (!trigger) return;
    const lib = libraries.find(item => item.id === trigger.dataset.library);
    editAccess(org, lib, users);
  };
  return section;
}

function editAccess(org, lib, users) {
  const dialog = document.createElement("dialog");
  dialog.className = "reviewer-dialog access-editor";
  dialog.setAttribute("aria-labelledby", "reviewer-title");
  const descriptions = {
    none: "无法打开或检索这个知识库。",
    read: "可阅读和检索已发布文档。",
    review: "另可发起分析、使用项目 Agent、查看变更和依据。",
    approve: "另可提交审批决定、保存知识文件。",
  };
  dialog.innerHTML = `<form><div class="assignment-head"><i class="library-icon" aria-hidden="true"></i><div>
    <h2 id="reviewer-title">选择成员</h2><p class="library-path">${esc(projectName(lib.remote))}</p></div></div>
    <div class="access-body" data-pick>
      <label class="member-search">搜索成员<input name="query" type="search" placeholder="输入邮箱或部分邮箱" autocomplete="off"></label>
      <div class="candidate-head"><span>成员邮箱</span><span>当前权限</span></div>
      <div class="candidate-list"></div>
      <div class="candidate-pages"><span role="status"></span><div><button type="button" data-prev class="btn">上一页</button><button type="button" data-next class="btn">下一页</button></div></div>
    </div>
    <div class="access-body" data-settings hidden>
      <h3 data-selected-title></h3><ul class="selected-members"></ul>
      <fieldset class="role-choices"><legend>设置权限</legend>${Object.entries(accessLabels).map(([key, label]) =>
        `<label><input type="radio" name="role" value="${key}"><span><b>${label}</b><small>${descriptions[key]}</small></span></label>`).join("")}</fieldset>
    </div>
    <p role="alert"></p><div class="actions"><span class="selection-count" role="status"></span>
      <button class="btn" type="button" data-secondary>取消</button><button class="btn primary" type="submit" disabled>下一步：设置权限</button></div></form>`;
  const form = dialog.querySelector("form");
  const find = selector => form.querySelector(selector);
  const selected = new Set();
  const roleOf = id => lib.roles[id] || "read";
  const pageSize = 8;
  let page = 0;
  let editing = false;
  let saving = false;

  function showCandidates() {
    const query = form.elements.query.value.trim().toLowerCase();
    const matches = users.filter(user => user.email.toLowerCase().includes(query));
    const start = page * pageSize;
    find(".candidate-list").innerHTML = matches.slice(start, start + pageSize).map(user =>
      `<label class="candidate"><input type="checkbox" value="${esc(user.id)}" aria-label="${esc(user.email)}"
         ${selected.has(user.id) ? "checked" : ""} ${user.enabled ? "" : "disabled"}>
         <span>${esc(user.email)}</span><small>${user.enabled ? accessLabels[roleOf(user.id)] : "已停用"}</small></label>`
    ).join("") || `<p class="empty">${users.length ? "没有匹配的成员" : "请先添加客户账号。"}</p>`;
    find(".candidate-pages span").textContent = matches.length > pageSize
      ? `${start + 1}–${Math.min(start + pageSize, matches.length)} / ${matches.length} 人` : `${matches.length} 人`;
    find(".candidate-pages div").hidden = matches.length <= pageSize;
    find("[data-prev]").disabled = page === 0;
    find("[data-next]").disabled = start + pageSize >= matches.length;
  }
  function updateActions() {
    const role = form.elements.role.value;
    const count = selected.size;
    find(".selection-count").textContent = `已选 ${count} 人`;
    find(".primary").textContent = editing ? "保存权限" : "下一步：设置权限";
    find(".primary").disabled = editing ? !role || ![...selected].some(id => roleOf(id) !== role) : count === 0;
  }
  function changeStep(toSettings) {
    editing = toSettings;
    find("[data-pick]").hidden = editing;
    find("[data-settings]").hidden = !editing;
    find("#reviewer-title").textContent = editing ? "设置成员权限" : "选择成员";
    find("[data-secondary]").textContent = editing ? "返回选人" : "取消";
    find("[role=alert]").textContent = "";
    if (editing) {
      find("[data-selected-title]").textContent = `已选成员（${selected.size}）`;
      find(".selected-members").innerHTML = users.filter(user => selected.has(user.id))
        .map(user => `<li>${esc(user.email)}</li>`).join("");
      for (const radio of form.elements.role) radio.checked = false;
      form.elements.role[0].focus();
    } else form.elements.query.focus();
    updateActions();
  }
  form.elements.query.oninput = () => { page = 0; showCandidates(); };
  find("[data-prev]").onclick = () => { page--; showCandidates(); };
  find("[data-next]").onclick = () => { page++; showCandidates(); };
  form.onchange = ({target}) => {
    if (target.type === "checkbox") {
      if (target.checked) selected.add(target.value);
      else selected.delete(target.value);
    }
    updateActions();
  };
  find("[data-secondary]").onclick = () => editing ? changeStep(false) : dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || find(".primary").disabled) return;
    if (!editing) { changeStep(true); return; }
    const role = form.elements.role.value;
    const roles = Object.fromEntries([...selected].filter(id => roleOf(id) !== role).map(id => [id, role]));
    saving = true;
    form.inert = true;
    try {
      await api(`/orgs/${org}/projects/${lib.id}/access`, "PUT", {roles});
      dialog.close();
      await render();
      document.querySelector(`button[data-library="${lib.id}"]`)?.focus();
      notice("知识库权限已保存");
    } catch (error) {
      find("[role=alert]").textContent = error.message;
    } finally {
      saving = false;
      form.inert = false;
    }
  };
  showCandidates();
  updateActions();
  document.body.append(dialog);
  dialog.showModal();
  form.elements.query.focus();
}

function formFields(fields) {
  return fields
    .map(
      ([name, label, type]) =>
        `<label>${label}<input name="${name}" type="${type || "text"}" ${["new","passwordOptional"].includes(name) ? 'minlength="8" maxlength="512" autocomplete="new-password"' : ""} ${name === "passwordOptional" ? "" : "required"}></label>`,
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
    '<h2>初始密码</h2><p>复制后交给客户，关闭后无法再查看。</p><input readonly aria-label="初始密码"><div class="actions"><button class="btn" data-copy>复制密码</button><button class="btn primary" data-close>完成</button></div>';
  document.body.append(d);
  d.querySelector("input").value = value;
  d.querySelector("[data-close]").onclick = () => d.close();
  d.querySelector("[data-copy]").onclick = async event => {
    try {
      await navigator.clipboard.writeText(value);
      event.target.textContent = "已复制";
    } catch {
      d.querySelector("input").select();
      event.target.textContent = "已选中，请手动复制";
    }
  };
  d.onclose = () => d.remove();
  d.showModal();
  d.querySelector("input").select();
}
function markdown(text, documents = files, base = link(currentId)) {
  const out = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    if (line === "<!-- devcontext:files -->") continue;
    const entry = line.match(/^- \[(.+)\]\((.+)\)$/);
    if (entry && Object.hasOwn(documents, entry[2])) {
      const row = document.createElement("p");
      const anchor = document.createElement("a");
      anchor.href = base + "/" + encodeURIComponent(entry[2]);
      anchor.textContent = entry[1];
      row.append(anchor);
      out.append(row);
      continue;
    }
    const m = line.match(/^(#{1,3}) (.*)$/);
    const el = document.createElement(m ? "h" + (m[1].length + 1) : "p");
    el.textContent = m ? m[2] : line;
    if (line) out.append(el);
  }
  return out;
}
function loginView() {
  const product = admin ? "平台管理后台" : "客户工作台";
  document.title = product + "登录 · DevContext";
  $("main").innerHTML = `<div class="login-frame">
    <div class="login-brand">
      <div class="login-wordmark"><span class="brandmark" aria-hidden="true"><b></b><b></b><b></b></span>DevContext</div>
      <div class="login-art" aria-hidden="true"><i></i><i></i><i></i></div>
    </div>
    <form id="login" class="login-form" aria-labelledby="login-heading">
      <h1 id="login-heading">登录${product}</h1>
      <div class="login-field"><label for="login-email">邮箱</label>
        <input id="login-email" name="email" type="email" autocomplete="username" placeholder="name@company.com" required></div>
      <div class="login-field"><label for="login-password">密码</label>
        <div class="password-wrap"><input id="login-password" name="password" type="password" autocomplete="current-password" required>
          <button type="button" id="password-visibility" aria-label="显示密码" aria-pressed="false">显示</button></div></div>
      <p id="login-error" role="alert"></p>
      <button id="login-submit" class="btn primary" type="submit">登录</button>
    </form>
  </div>`;
  const form = $("login");
  const password = $("login-password");
  const visibility = $("password-visibility");
  visibility.onclick = () => {
    const reveal = password.type === "password";
    password.type = reveal ? "text" : "password";
    visibility.textContent = reveal ? "隐藏" : "显示";
    visibility.setAttribute("aria-pressed", String(reveal));
    visibility.setAttribute("aria-label", reveal ? "隐藏密码" : "显示密码");
  };
  const submit = $("login-submit");
  const errorLine = $("login-error");
  form.oninput = () => { errorLine.textContent = ""; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    submit.textContent = "登录中…";
    errorLine.textContent = "";
    try {
      await api("/login", "POST", Object.fromEntries(new FormData(e.target)));
      me = await api("/me");
      render();
    } catch (error) {
      errorLine.textContent = error.message;
    } finally {
      submit.disabled = false;
      submit.textContent = "登录";
    }
  };
}
function projectName(remote) {
  return remote === "@environment" ? "开发环境" : remote;
}
function tree(paths, selected = activeFile, base = link(currentId), prefix = "") {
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
          `<a class="tree-link" ${path === selected ? 'aria-current="page"' : ""} href="${base}/${encodeURIComponent(path)}">${esc(path.slice(prefix.length))}</a>`,
      )
      .join("") +
    [...dirs]
      .map(
        ([dir, group]) =>
          `<details open><summary>${esc(dir)}</summary>${tree(group, selected, base, prefix + dir + "/")}</details>`,
      )
      .join("")
  );
}
function libraryReader(paths, path, base, { editable = false, customer = false } = {}) {
  const actions = editable ? button("编辑", "edit") + button("保存", "save", true) : "";
  return `<section class="library-reader">
    <nav class="tree" aria-label="文件目录"><div class="reader-tools"><h2>文件目录</h2>${editable ? '<button class="btn new-file" data-act="newFile" aria-label="新建文件" title="新建文件">＋</button>' : ""}</div>
      ${tree(paths, path, base)}</nav>
    <div class="reader-page"><header><span>${esc(path)}</span><span class="file-tools"><small id="file-state">${editable ? "" : "只读"}</small>${actions}</span></header>
      <article id="${customer ? "preview" : "published-file"}" class="document"></article>
      ${editable ? '<textarea id="draft" aria-label="Markdown 编辑器" hidden></textarea>' : ""}
    </div></section>`;
}
async function readAdminLibrary(parts, view, organizations) {
  const [, orgId, libraryId, encodedPath] = parts;
  const org = organizations.find(item => item.id === orgId);
  detailHeading("知识库内容", "#orgs", "返回组织与账号", org?.name);
  $("main").replaceChildren();
  try {
    if (!org || !libraryId) throw Error("找不到该知识库");
    const endpoint = `/orgs/${org.id}/libraries/${encodeURIComponent(libraryId)}/knowledge`;
    const library = await api(endpoint);
    if (view !== latestView) return;
    activeOrg = org.id;
    sessionStorage.setItem("dc.live.org." + me.id, activeOrg);
    $("title").textContent = projectName(library.remote);
    const paths = Object.keys(library.files).sort();
    const path = encodedPath ? decodeURIComponent(encodedPath)
      : Object.hasOwn(library.files, "index.md") ? "index.md" : paths[0];
    const base = `#library/${org.id}/${encodeURIComponent(libraryId)}`;
    $("main").innerHTML = paths.length ? libraryReader(paths, path, base)
      : '<section class="sheet empty">该知识库暂无已发布的文档。</section>';
    if (paths.length) {
      const body = Object.hasOwn(library.files, path) ? library.files[path] || "此文件为空。" : "该文件不存在。";
      $("published-file").replaceChildren(markdown(body, library.files, base));
    }
  } catch (error) {
    if (view === latestView) $("main").innerHTML = `<p class="sheet" role="alert">${esc(error.message)}</p>`;
  }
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
  displayedAccess = null;
  stream?.close();
  stream = null;
  if (me) {
    const isPlatformAdmin = me.org === null;
    if (admin !== isPlatformAdmin) {
      location.replace(isPlatformAdmin ? "/admin/" : "/user/");
      return;
    }
    const onboardingKey = "dc.live.onboarded." + me.id;
    if (!isPlatformAdmin && !location.hash && !localStorage.getItem(onboardingKey)) {
      localStorage.setItem(onboardingKey, "1");
      history.replaceState(null, "", "#setup");
    }
  }
  $("product").textContent = admin ? "平台管理后台" : "客户工作台";
  $("identity").textContent = me?.email || "";
  $("nav").replaceChildren();
  $("detail-back").hidden = true;
  $("heading-context").textContent = "";
  document.body.dataset.sessionView = me ? "workspace" : "login";
  document.title = $("product").textContent + " · DevContext";
  if (!me) {
    $("main").inert = false;
    document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
    activeOrg = undefined;
    loginView();
    return;
  }
  try {
    $("main").inert = true;
    const parts = location.hash.slice(1).split("/"),
      area = parts[0];
    currentId = parts[1] || "";
    const selected = admin ? "orgs" : area === "project" || !area ? "projects" : area;
    const icons = {
      projects: '<path d="M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4"/>',
      setup: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
      account: '<circle cx="12" cy="8" r="3.5"/><path d="M4.5 21v-2a7.5 7.5 0 0 1 15 0v2"/>',
      orgs: '<path d="M4 21V5l12-2v18m0-13h4v13M2 21h20M8 8h1m2 0h1m-4 4h1m2 0h1"/>'
    };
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
          `<a href="#${key}" title="${text}" aria-label="${text}" ${key === selected ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg><span>${text}</span></a>`,
      )
      .join("");
    const list = admin ? [] : await api("/projects");
    if (view !== latestView) return;
    const total = list.reduce((n, item) => n + (item.can_approve ? item.pending : 0), 0);
    if (total) {
      const approvals = $("nav").querySelector('[href="#projects"]');
      approvals.setAttribute("aria-label", `变更审批，${total} 条待审批`);
      approvals.insertAdjacentHTML("beforeend", `<b class="badge" aria-hidden="true">${total}</b>`);
    }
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
      $("identity").insertAdjacentHTML("beforeend", button("退出", "logout"));
      if (area === "library") {
        await readAdminLibrary(parts, view, os);
        return;
      }
      const previousOrg = activeOrg || sessionStorage.getItem("dc.live.org." + me.id);
      activeOrg = os.find(o => o.id === previousOrg)?.id || os[0]?.id;
      if (activeOrg) sessionStorage.setItem("dc.live.org." + me.id, activeOrg);
      const [users, libraries] = activeOrg
        ? await Promise.all([
            api("/orgs/" + activeOrg + "/accounts"),
            api("/orgs/" + activeOrg + "/libraries"),
          ])
        : [[], []];
      if (view !== latestView) return;
      $("title").textContent = "组织与账号";
      const selectedOrg = os.find(org => org.id === activeOrg);
      const organizationControl = selectedOrg ? `
        <div class="org-control">
          <span id="org-label">当前组织</span>
          <div class="org-picker">
            <button type="button" id="org" aria-haspopup="listbox" aria-expanded="false"
              aria-labelledby="org-label org-name" aria-controls="org-options">
              <span id="org-name">${esc(selectedOrg.name)}</span><i aria-hidden="true"></i>
            </button>
            <div id="org-options" role="listbox" aria-labelledby="org-label" hidden>
              ${os.map(org => `<button type="button" role="option" tabindex="-1" data-org="${esc(org.id)}"
                aria-selected="${org.id === activeOrg}">${esc(org.name)}</button>`).join("")}
            </div>
          </div>
        </div>` : "";
      $("main").innerHTML =
        `<div class="org-tools">${organizationControl}${button("新建组织", "newOrg")}</div>
        <section class="sheet account-sheet"><div class="headrow"><h2>客户账号</h2>${activeOrg ? button("添加客户", "newUser", true) : ""}</div>
        ${users.length ? `<div class="table-scroll" role="region" aria-label="客户账号列表" ${users.length > 8 ? 'tabindex="0"' : ""}><table class="accounts"><thead><tr><th>登录邮箱</th><th>账号状态</th><th>操作</th></tr></thead><tbody>${users.map(u => `<tr><td>${esc(u.email)}</td><td><span class="account-status" data-enabled="${u.enabled}">${u.enabled ? "已启用" : "已停用"}</span></td><td>${button(u.enabled ? "停用" : "启用", "status/" + u.id + "/" + !u.enabled)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">${activeOrg ? "此组织还没有客户账号。" : "创建组织后即可添加客户账号。"}</p>`}</section>`;
      if (selectedOrg) bindOrgPicker();
      if (activeOrg) $("main").append(reviewerList(activeOrg, libraries, users));
      return;
    }
    if (area === "account") {
      $("title").textContent = "我的账号";
      $("main").innerHTML =
        `<section class="sheet">${esc(me.email)}<div class="actions">${button("修改密码", "password")}${button("退出", "logout")}</div></section>`;
      return;
    }
    const p = list.find((x) => x.id === currentId);
    if (!p && area === "project") {
      detailHeading("项目访问受限", "#projects", "返回变更审批列表");
      $("main").innerHTML = permissionNote("暂无项目访问权限", "此项目不存在或当前账号没有访问权限。请联系平台管理员。");
      return;
    }
    if (!p) {
      $("title").textContent = "变更审批";
      $("main").innerHTML =
        `<section class="sheet list">${list.map((x) => `<a class="library-open" href="${link(x.id, x.pending ? "report" : "knowledge")}" aria-label="${esc(projectName(x.remote))}${x.pending ? `，${x.pending} 条待审批` : ""}">${libraryLabel(x.remote, x.pending)}${x.access === "read" ? "<small>只读知识</small>" : ""}</a>`).join("") || "还没有关联项目。请先在 Gateway 登录并接入 Codex。"}</section>`;
      return;
    }
    displayedAccess = p.access;
    const review = parts[2] === "report";
    detailHeading(projectName(p.remote), "#projects", "返回变更审批列表");
    const top = `<div class="bar"><nav class="tabs" aria-label="项目视图"><a href="${link(p.id, "report")}" ${review ? 'aria-current="page"' : ""}>变更审批</a><a href="${link(p.id)}" ${!review ? 'aria-current="page"' : ""}>项目知识</a></nav>${!review && ["review","approve"].includes(p.access) ? button("立即分析", "analyze") : ""}</div>`;
    const canReview = ["review", "approve"].includes(p.access);
    if (review && !canReview) {
      $("main").innerHTML = top + permissionNote("暂无变更审阅权限",
        "你的账号只能阅读已发布知识。如需查看建议和依据，请联系平台管理员开通审阅或审批权限。");
      return;
    }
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
        top + (p.can_approve ? "" : permissionNote("仅可审阅", "你可以查看建议和依据。提交决定需要审批发布权限。")) +
        `<section class="sheet review-sheet">${items.map((s, i) => `<article class="suggestion"><div><label><input type="checkbox" data-choice="${i}" ${(done ? r.accepted : draft).includes(i) ? "checked" : ""} ${done || !p.can_approve ? "disabled" : ""}> <b>${esc(s.title)}</b></label><p>${esc(s.reason)}</p><details><summary>查看依据</summary><blockquote>${esc(s.quote)}</blockquote></details></div><div class="change-file"><header><strong class="change-type" data-type="${esc(s.action)}">${esc(({add:"新增", modify:"修改", archive:"归档"})[s.action])}</strong> ${esc(s.path)}</header>${s.action === "archive" ? "" : `<pre>${esc(s.markdown)}</pre>`}</div></article>`).join("") || "当前没有待审批的知识变更。"}${r && !done && p.can_approve ? `<div class="actions review-decision"><span data-tally aria-live="polite"></span>${button("提交审批", "approve")}</div>` : ""}</section>`;
      updateDecision();
      return;
    }
    const [k, ch] = await Promise.all([
      api("/projects/" + p.id + "/knowledge"),
      canReview ? api("/projects/" + p.id + "/chat") : [],
    ]);
    if (view !== latestView) return;
    files = k.files;
    head = k.head;
    const requested = decodeURIComponent(parts[3] || "index.md");
    activeFile = requested;
    const d = canReview ? getDraft() : { text: files[activeFile] || "" };
    const chatHistory = ch.map(turn => {
      const suggestion = typeof turn.reply?.markdown === "string"
        ? `<details><summary>查看建议稿</summary><pre>${esc(turn.reply.markdown)}</pre></details>` : "";
      const state = {queued:"等待处理", running:"正在处理", failed:"处理失败"};
      return `<div class="chat-turn"><p><b>你</b> · ${esc(turn.request.path)}<br>${esc(turn.request.message)}</p><p><b>Agent</b><br>${esc(turn.reply?.message || state[turn.status] || turn.status)}</p>${suggestion}</div>`;
    }).join("");
    $("main").innerHTML =
      top + (!canReview ? permissionNote("只读知识", "你可以阅读已发布文档。查看变更和使用项目 Agent 需要审阅权限。") : "") +
      `<div class="workspace${canReview ? "" : " single-pane"}">${libraryReader([...new Set(["index.md", ...Object.keys(files)])].sort(), activeFile, link(p.id), { editable: p.can_approve, customer: true })}${canReview ? `<section class="chatpane"><h2>Agent 对话</h2><div class="chat-history">${chatHistory}<p id="progress" role="status"></p></div><div class="chat-compose"><label>当前文件 · ${esc(activeFile)}<textarea id="message" rows="3" placeholder="描述想修改的内容…"></textarea></label>${button("发送", "chat", true)}</div></section>` : ""}</div>`;
    const save = document.querySelector('[data-act="save"]');
    if (save) {
      save.disabled = d.text === (files[activeFile] || "");
      save.hidden = save.disabled;
    }
    if ($("draft")) $("draft").value = d.text;
    if (d.text !== (files[activeFile] || "")) $("file-state").textContent = "未保存草稿";
    $("preview").replaceChildren(markdown(d.text || "暂无知识正文。"));
    const pending = ch.findLast((x) =>
      ["running", "queued"].includes(x.status),
    );
    if (pending) watch(pending.id, true);
    else if (p.active_run) watch(p.active_run, false);
  } catch (e) {
    if (view === latestView) {
      if (e.status === 403 || e.status === 404) $("main").innerHTML = permissionNote("无法访问此内容", e.message);
      else notice(e.message);
    }
  } finally {
    if (view === latestView) $("main").inert = false;
  }
}
function watch(id, chat) {
  stream?.close();
  const source = new EventSource("/api/runs/" + id + "/stream");
  stream = source;
  const project = currentId;
  source.addEventListener("access-revoked", () => { source.close(); if (source === stream) render(); });
  source.onmessage = (e) => {
    if ($("progress"))
      $("progress").textContent =
        "处理中 · " + (JSON.parse(e.data).action || JSON.parse(e.data).type);
  };
  source.addEventListener("end", async () => {
    source.close();
    try {
      const run = await api("/runs/" + id);
      if (source !== stream || currentId !== project) return;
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
function bindOrgPicker() {
  const trigger = $("org"), list = $("org-options"), picker = trigger.parentElement;
  const options = [...list.children];
  function close() {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  function open() {
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    list.querySelector('[aria-selected="true"]').focus();
  }
  trigger.onclick = () => list.hidden ? open() : close();
  picker.onfocusout = event => {
    if (!picker.contains(event.relatedTarget)) close();
  };
  picker.onkeydown = event => {
    if (event.key === "Escape" && !list.hidden) {
      close();
      trigger.focus();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (list.hidden) open();
      else {
        const index = options.indexOf(document.activeElement);
        const next = {Home: 0, End: options.length - 1, ArrowUp: index - 1, ArrowDown: index + 1};
        options[(next[event.key] + options.length) % options.length].focus();
      }
    }
  };
  list.onclick = async event => {
    const option = event.target.closest("[data-org]");
    if (!option) return;
    close();
    trigger.focus();
    if (activeOrg === option.dataset.org) return;
    activeOrg = option.dataset.org;
    await render();
    $("org")?.focus();
  };
}
document.addEventListener("pointerdown", event => {
  const list = $("org-options");
  if (list && !list.hidden && !event.target.closest(".org-picker")) {
    list.hidden = true;
    $("org").setAttribute("aria-expanded", "false");
  }
});
function updateDecision() {
  const submit = document.querySelector('[data-act="approve"]');
  if (!submit) return;
  const accepted = document.querySelectorAll("[data-choice]:checked").length;
  const rejected = document.querySelectorAll("[data-choice]").length - accepted;
  const hasSuggestions = accepted + rejected > 0;
  document.querySelector("[data-tally]").textContent = hasSuggestions ? `将采纳 ${accepted} 条，反对 ${rejected} 条` : "";
  submit.textContent = hasSuggestions ? (accepted ? "提交审批" : "提交全部反对") : "确认完成";
  submit.classList.toggle("primary", accepted > 0);
}
document.addEventListener("change", (e) => {
  if (e.target.dataset.choice) {
    updateDecision();
    sessionStorage.setItem(
      "review." + report.id,
      JSON.stringify(
        [...document.querySelectorAll("[data-choice]:checked")].map((x) =>
          Number(x.dataset.choice),
        ),
      ),
    );
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "draft") {
    storeDraft({ ...getDraft(), text: e.target.value });
    const changed = e.target.value !== (files[activeFile] || "");
    const save = document.querySelector('[data-act="save"]');
    save.disabled = !changed;
    save.hidden = !changed;
    $("file-state").textContent = changed ? "未保存草稿" : "";
  }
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
      ask("新建组织", [["name", "组织名称"]], async v => {
        const org = await api("/orgs", "POST", v);
        activeOrg = org.id;
      });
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
    const originView = latestView;
    if (a === "analyze") {
      const r = await api("/projects/" + currentId + "/analyze", "POST");
      if (originView !== latestView) return;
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
      if (originView !== latestView) return;
      watch(r.id, true);
      $("message").value = "";
    }
    if (a === "edit") {
      $("draft").hidden = !$("draft").hidden;
      $("preview").hidden = !$("draft").hidden;
      $("preview").replaceChildren(markdown(getDraft().text));
      e.target.closest("button").textContent = $("draft").hidden ? "编辑" : "预览";
      if (!$("draft").hidden) $("draft").focus();
    }
    if (a === "save") {
      const key = draftKey(), draft = getDraft(), view = latestView;
      const result = await api("/projects/" + currentId + "/file", "PUT", {
        baseline: draft.base,
        path: activeFile,
        markdown: getDraft().text,
      });
      const latest = JSON.parse(sessionStorage.getItem(key) || "null");
      if (latest && latest.text !== draft.text) {
        sessionStorage.setItem(key, JSON.stringify({ ...latest, base: result.head }));
      } else sessionStorage.removeItem(key);
      if (latestView === view) render();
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
    if (err.status === 403) await render();
    notice(err.message);
  }
});
let checkingAccess = false;
async function refreshAccess() {
  if (checkingAccess || !displayedAccess || document.hidden) return;
  checkingAccess = true;
  const view = latestView;
  try {
    const list = await api("/projects");
    if (view === latestView && list.find(p => p.id === currentId)?.access !== displayedAccess) {
      $("main").replaceChildren();
      await render();
    }
  } catch (error) {
    if (view === latestView) notice(error.message);
  } finally {
    checkingAccess = false;
  }
}
window.addEventListener("focus", refreshAccess);
document.addEventListener("visibilitychange", refreshAccess);
setInterval(refreshAccess, 15000);
window.addEventListener("hashchange", render);
api("/me")
  .then((account) => {
    me = account;
  })
  .catch(() => {})
  .finally(render);
