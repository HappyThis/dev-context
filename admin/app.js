"use strict";

let activeOrg = state.orgs[0]?.id;
let orgQuery = "";
let accountQuery = "";

function organizationList() {
  const query = orgQuery.trim().toLowerCase();
  const results = state.orgs.filter(org => org.name.toLowerCase().includes(query));
  if (!results.length) return empty(query ? "没有匹配的组织。" : "暂无组织。", query ? "" : "用左上角的「新建组织」创建第一个组织。");
  return results.map(org => `<button type="button" class="org-option" data-act="org"
    data-value="${escape(org.id)}" aria-pressed="${activeOrg === org.id}">
    <span class="org-icon">${icon("building")}</span>
    <span class="org-name">${escape(org.name)}</span>
    <span class="org-count" aria-label="${org.users.length} 个账号">${org.users.length}</span>
  </button>`).join("");
}

function accountRows(org) {
  const query = accountQuery.trim().toLowerCase();
  const matches = org.users.filter(user => user.email.toLowerCase().includes(query));
  if (!matches.length) {
    return empty(org.users.length ? "没有匹配的客户账号。" : "这个组织还没有客户账号。", org.users.length ? "" : "用右上角的「添加客户」创建第一个登录账号。");
  }
  const rows = matches.map(user => {
    const status = user.disabled ? "已停用" : "已启用";
    const action = user.disabled ? "启用" : "停用";
    return `<tr>
      <td class="email-cell">${escape(user.email)}</td>
      <td><wa-badge pill appearance="filled" variant="${user.disabled ? "neutral" : "success"}">${status}</wa-badge></td>
      <td><wa-button size="small" appearance="plain" data-act="accountStatus"
        data-value="${escape(user.email)}" aria-label="${action} ${escape(user.email)}">${action}</wa-button></td>
    </tr>`;
  }).join("");
  return `<table><thead><tr><th scope="col">登录邮箱</th><th scope="col">账号状态</th><th scope="col">操作</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function render() {
  const org = state.orgs.find(item => item.id === activeOrg) || state.orgs[0];
  activeOrg = org?.id;
  $("orglist").innerHTML = organizationList();
  if (!org) {
    $("directory").innerHTML = empty("请先创建组织。","组织是客户账号的归属单位，创建后才能添加客户。");
    return;
  }
  $("directory").innerHTML = `<div class="panel-heading tenant-header">
    <div>
      <h2>${escape(org.name)}${org.id === primaryOrg ? ' <wa-badge appearance="filled" variant="neutral">示例组织</wa-badge>' : ""}</h2>
      <p class="account-total">客户账号 · ${org.users.length}</p>
    </div>
    <wa-button size="small" variant="brand" data-act="addUser">添加客户</wa-button>
  </div>
  <div class="account-filter">
    <label class="email-filter">${icon("search")}<input type="search" id="account-search"
      aria-label="搜索客户邮箱" placeholder="搜索邮箱" value="${escape(accountQuery)}"></label>
  </div>
  <div id="accounts">${accountRows(org)}</div>`;
  $("account-search").oninput = event => {
    accountQuery = event.target.value;
    $("accounts").innerHTML = accountRows(org);
  };
}

function createOrganization() {
  dialog("新建组织",field("组织名称","name"),"创建组织",form => {
    const name = form.get("name").trim();
    if (!name || state.orgs.some(org => org.name === name)) return "请输入未使用的组织名称。";
    const org = {id:crypto.randomUUID(),name,users:[]};
    state.orgs.push(org);
    orgQuery = "";
    accountQuery = "";
    $("search").value = "";
    activeOrg = org.id;
    toast("组织已创建");
  });
}

function randomPassword() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => alphabet[byte % alphabet.length]).join("");
}

function passwordField(password, editable) {
  return `<div class="password-controls">
    ${field("初始密码","pw","text",`id="initial-password" value="${escape(password)}" ${editable ? 'minlength="6" autocomplete="new-password"' : "readonly"}`)}
    ${editable ? '<wa-button size="small" appearance="outlined" data-act="regeneratePassword">重新生成</wa-button>' : ""}
    <wa-button size="small" appearance="outlined" data-act="copyPassword">复制密码</wa-button>
  </div><p id="password-feedback" role="status"></p>`;
}

function createCustomer() {
  const org = state.orgs.find(item => item.id === activeOrg);
  dialog("添加客户账号",`<p class="sub">所属组织 · ${escape(org.name)}</p>`
    + field("登录邮箱","email","email")
    + passwordField(randomPassword(),true),"创建账号",async form => {
    const email = form.get("email").trim().toLowerCase();
    if (orgOf(email)) return "此邮箱已创建账号。";
    const password = form.get("pw");
    const salt = crypto.randomUUID();
    const digest = await hash(password,salt);
    if (orgOf(email)) return "此邮箱已创建账号。";
    const currentOrg = state.orgs.find(item => item.id === org.id);
    if (!currentOrg) return "此组织已不存在。";
    currentOrg.users.push({email,salt,digest});
    accountQuery = "";
    save();
    render();
    dialog("客户账号已创建",`<p class="account-reference">${escape(email)}</p>
      <p class="sub">请复制初始密码，关闭后将无法再次查看。</p>${passwordField(password,false)}`,"完成",()=>{});
    $("cancel").hidden = true;
    return false;
  });
}

function manageAccountStatus(email) {
  const org = state.orgs.find(item => item.id === activeOrg);
  const user = org?.users.find(item => item.email === email);
  if (!user) return;
  const disabled = !user.disabled;
  const action = disabled ? "停用" : "启用";
  const message = disabled ? "停用后，客户将退出已登录的工作台和 Gateway。" : "启用后，客户可以重新登录。";
  dialog(`${action}客户账号`,`<p class="account-reference">${escape(email)}</p><p class="sub">${message}</p>`,
    `确认${action}`,() => {
      const current = state.orgs.find(item => item.id === org.id)?.users.find(item => item.email === email);
      if (!current) return "此账号已不存在。";
      current.disabled = disabled;
      clearDisabledSessions();
      toast(`客户账号已${action}`);
    });
}

async function copyInitialPassword() {
  const input = $("initial-password");
  const feedback = $("password-feedback");
  if (!input.value) return;
  try {
    await navigator.clipboard.writeText(input.value);
    feedback.textContent = "密码已复制。";
  } catch {
    input.focus();
    input.select();
    feedback.textContent = "已选中密码，可手动复制。";
  }
}

$("search").addEventListener("input",event => {
  orgQuery = event.target.value;
  $("orglist").innerHTML = organizationList();
});
$("dialog").addEventListener("close",() => {
  const input = $("initial-password");
  if (input && !$("dialog").open) {
    input.value = "";
    input.removeAttribute("value");
  }
});
document.addEventListener("click",event => {
  const button = event.target.closest("[data-act]");
  if (!button) return;
  const {act,value} = button.dataset;
  if (act === "newOrg") createOrganization();
  if (act === "addUser") createCustomer();
  if (act === "accountStatus") manageAccountStatus(value);
  if (act === "copyPassword") copyInitialPassword();
  if (act === "regeneratePassword") {
    $("initial-password").value = randomPassword();
    $("password-feedback").textContent = "已生成新密码。";
  }
  if (act === "org") {
    activeOrg = value;
    accountQuery = "";
    renderWithFocus(button);
  }
});
render();
