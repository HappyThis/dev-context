import { api, esc, notice, session } from "../shared/ui.js";
import { libraryLabel, projectName } from "../shared/knowledge.js";

const accessLabels = {none:"无访问", read:"只读知识", review:"审阅变更", approve:"审批发布"};

export function reviewerList(org, libraries, users) {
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
      await session.render();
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
