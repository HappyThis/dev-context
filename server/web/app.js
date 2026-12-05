import { $, api, consoleScope, esc, notice, session } from "./shared/ui.js";
import { loginView } from "./shared/login.js";

const admin = consoleScope === "admin";
const screen = admin ? await import("./admin/organizations.js") : await import("./customer/projects.js");
let headingProject;

async function render() {
  const view = ++session.view;
  screen.resetView();
  const me = session.account;
  if (me && !admin) {
    const onboardingKey = "dc.live.onboarded." + me.id;
    if (!location.hash && !localStorage.getItem(onboardingKey)) {
      localStorage.setItem(onboardingKey, "1");
      history.replaceState(null, "", "#setup");
    }
  }
  const parts = location.hash.slice(1).split("/");
  const area = parts[0];
  const projectId = me && !admin && area === "project" ? parts[1] : null;
  $("product").textContent = admin ? "平台管理后台" : "客户工作台";
  $("identity").textContent = me?.email || "";
  $("nav").replaceChildren();
  if (!projectId || projectId !== headingProject) {
    $("detail-back").hidden = true;
    $("heading-context").textContent = "";
  }
  headingProject = projectId;
  document.body.dataset.sessionView = me ? "workspace" : "login";
  document.title = $("product").textContent + " · DevContext";
  if (!me) {
    $("main").inert = false;
    document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
    loginView(admin);
    return;
  }
  try {
    $("main").inert = true;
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
    await screen.renderView(parts, view);
  } catch (e) {
    if (view === session.view) {
      if (e.status === 403 || e.status === 404) $("main").innerHTML = `<section class="permission-note" role="status"><h2>无法访问此内容</h2><p>${esc(e.message)}</p></section>`;
      else notice(e.message);
    }
  } finally {
    if (view === session.view) $("main").inert = false;
  }
}

document.addEventListener("click", async (e) => {
  const a = e.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  try {
    if (a === "logout") {
      await api("/logout", "POST");
      session.account = null;
      render();
      return;
    }
    await screen.handleAction(a, e);
  } catch (err) {
    if (err.status === 403) await render();
    notice(err.message);
  }
});

session.render = render;
window.addEventListener("hashchange", render);
api("/me")
  .then((account) => {
    session.account = account;
  })
  .catch(() => {})
  .finally(render);
