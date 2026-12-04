import { $, api, ask, button, esc, notice, session } from "../shared/ui.js";
import { detailHeading, libraryReader, markdown, projectName } from "../shared/knowledge.js";
import { reviewerList } from "./access.js";

let activeOrg;
export function resetView() {
  if (!session.account) activeOrg = undefined;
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
async function readAdminLibrary(parts, view, organizations) {
  const [, orgId, libraryId, encodedPath] = parts;
  const org = organizations.find(item => item.id === orgId);
  detailHeading("知识库内容", "#orgs", "返回组织与账号", org?.name);
  $("main").replaceChildren();
  try {
    if (!org || !libraryId) throw Error("找不到该知识库");
    const endpoint = `/orgs/${org.id}/libraries/${encodeURIComponent(libraryId)}/knowledge`;
    const library = await api(endpoint);
    if (view !== session.view) return;
    activeOrg = org.id;
    sessionStorage.setItem("dc.live.org." + session.account.id, activeOrg);
    $("title").textContent = projectName(library.remote);
    const paths = Object.keys(library.files).sort();
    const path = encodedPath ? decodeURIComponent(encodedPath)
      : Object.hasOwn(library.files, "index.md") ? "index.md" : paths[0];
    const base = `#library/${org.id}/${encodeURIComponent(libraryId)}`;
    $("main").innerHTML = paths.length ? libraryReader(paths, path, base)
      : '<section class="sheet empty">该知识库暂无已发布的文档。</section>';
    if (paths.length) {
      const body = Object.hasOwn(library.files, path) ? library.files[path] || "此文件为空。" : "该文件不存在。";
      $("published-file").replaceChildren(markdown(body, library.files, base, path));
    }
  } catch (error) {
    if (view === session.view) $("main").innerHTML = `<p class="sheet" role="alert">${esc(error.message)}</p>`;
  }
}

function bindAccountSearch(view) {
  const form = $("account-search"), results = $("account-search-results");
  let search = 0;
  form.onsubmit = async event => {
    event.preventDefault();
    const query = form.elements.email.value.trim();
    const searchId = ++search;
    if (!query) {
      results.replaceChildren();
      return;
    }
    results.innerHTML = '<p role="status">正在搜索客户账号…</p>';
    try {
      const users = await api("/accounts/search?q=" + encodeURIComponent(query));
      if (view !== session.view || searchId !== search) return;
      results.innerHTML = users.length
        ? `<div class="table-scroll" role="region" aria-label="客户账号搜索结果"><table class="accounts search-results">
          <thead><tr><th>登录邮箱</th><th>所属组织</th><th>账号状态</th><th>操作</th></tr></thead>
          <tbody>${users.map(user => `<tr><td>${esc(user.email)}</td><td>${esc(user.org_name)}</td>
            <td><span class="account-status" data-enabled="${user.enabled}">${user.enabled ? "已启用" : "已停用"}</span></td>
            <td><a href="#orgs/${encodeURIComponent(user.org_id)}/${encodeURIComponent(user.id)}" aria-label="查看账号 ${esc(user.email)}">查看账号</a></td></tr>`).join("")}</tbody>
          </table></div>`
        : '<p role="status">没有找到匹配的客户账号。</p>';
    } catch (error) {
      if (view === session.view && searchId === search) results.innerHTML = `<p role="alert">${esc(error.message)}</p>`;
    }
  };
}

export async function renderView(parts, view) {
  const area = parts[0];
  const os = await api("/orgs");
  if (view !== session.view) return;
  $("identity").insertAdjacentHTML("beforeend", button("退出", "logout"));
  if (area === "library") {
    await readAdminLibrary(parts, view, os);
    return;
  }
  const previousOrg = parts[1] || activeOrg || sessionStorage.getItem("dc.live.org." + session.account.id);
  activeOrg = os.find(o => o.id === previousOrg)?.id || os[0]?.id;
  if (activeOrg) sessionStorage.setItem("dc.live.org." + session.account.id, activeOrg);
  const [users, libraries] = activeOrg
    ? await Promise.all([
        api("/orgs/" + activeOrg + "/accounts"),
        api("/orgs/" + activeOrg + "/libraries"),
      ])
    : [[], []];
  if (view !== session.view) return;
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
    `<section class="sheet account-search">
      <form id="account-search" role="search">
        <label for="account-email-search">按邮箱搜索客户</label>
        <input id="account-email-search" name="email" type="search" maxlength="254" placeholder="输入完整或部分邮箱" required>
        <button class="btn" type="submit">搜索</button>
      </form>
      <div id="account-search-results"></div>
    </section>
    <div class="org-tools">${organizationControl}${button("新建组织", "newOrg")}</div>
    <section class="sheet account-sheet"><div class="headrow"><h2>客户账号</h2>${activeOrg ? button("添加客户", "newUser", true) : ""}</div>
    ${users.length ? `<div class="table-scroll" role="region" aria-label="客户账号列表" ${users.length > 8 ? 'tabindex="0"' : ""}><table class="accounts"><thead><tr><th>登录邮箱</th><th>账号状态</th><th>操作</th></tr></thead><tbody>${users.map(u => `<tr id="account-${esc(u.id)}" tabindex="-1"><td>${esc(u.email)}</td><td><span class="account-status" data-enabled="${u.enabled}">${u.enabled ? "已启用" : "已停用"}</span></td><td>${button(u.enabled ? "停用" : "启用", "status/" + u.id + "/" + !u.enabled)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">${activeOrg ? "此组织还没有客户账号。" : "创建组织后即可添加客户账号。"}</p>`}</section>`;
  bindAccountSearch(view);
  if (selectedOrg) bindOrgPicker();
  if (activeOrg) $("main").append(reviewerList(activeOrg, libraries, users));
  if (parts[2]) {
    const row = $("account-" + parts[2]);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      requestAnimationFrame(() => { if (view === session.view) row.focus({ preventScroll: true }); });
    }
  }
  return;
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
    history.replaceState(null, "", "#orgs/" + activeOrg);
    await session.render();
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
export async function handleAction(a) {
  if (a === "newOrg")
    ask("新建组织", [["name", "组织名称"]], async v => {
      const org = await api("/orgs", "POST", v);
      activeOrg = org.id;
      history.replaceState(null, "", "#orgs/" + activeOrg);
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
    session.render();
  }
}
