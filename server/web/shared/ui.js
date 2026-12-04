export const $ = (id) => document.getElementById(id);
export const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

export const consoleScope = location.pathname.startsWith("/admin") ? "admin" : "customer";
export const session = { account: null, view: 0, render: null };
let noticeTimer;
export function notice(text) {
  $("notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("notice").textContent = ""), 5000);
}
export async function api(path, method = "GET", body) {
  const scope = ["/login", "/me", "/logout"].includes(path) ? `?console=${consoleScope}` : "";
  const response = await fetch("/api" + path + scope, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/login") {
      session.account = null;
      session.render();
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
export function button(text, act, primary = false) {
  return `<button class="btn ${primary ? "primary" : ""}" data-act="${act}">${text}</button>`;
}
function formFields(fields) {
  return fields
    .map(
      ([name, label, type]) =>
        `<label>${label}<input name="${name}" type="${type || "text"}" ${["new","passwordOptional"].includes(name) ? 'minlength="8" maxlength="512" autocomplete="new-password"' : ""} ${name === "passwordOptional" ? "" : "required"}></label>`,
    )
    .join("");
}
export function ask(title, fields, handler) {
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
      await session.render();
    } catch (e) {
      dialog.querySelector("[role=alert]").textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  };
}
