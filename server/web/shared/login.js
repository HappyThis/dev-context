import { $, api, session } from "./ui.js";

export function loginView(admin) {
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
      session.account = await api("/me");
      session.render();
    } catch (error) {
      errorLine.textContent = error.message;
    } finally {
      submit.disabled = false;
      submit.textContent = "登录";
    }
  };
}
