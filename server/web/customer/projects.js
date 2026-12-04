import { $, api, ask, button, esc, notice, session } from "../shared/ui.js";
import { detailHeading, libraryLabel, libraryReader, markdown, projectName } from "../shared/knowledge.js";

let stream, displayedAccess;
export function resetView() {
  displayedAccess = null;
  stream?.close();
  stream = null;
}

const link = (id, tab = "knowledge") => "#project/" + id + "/" + tab;
function permissionNote(title, message) {
  return `<section class="permission-note" role="status"><h2>${esc(title)}</h2><p>${esc(message)}</p></section>`;
}
let report, head = "", currentId = "", activeFile = "";
const runLink = (project, run) => link(project, "report") + "/" + run;
const runLabel = {
  queued: "等待处理", running: "处理中", ready: "待审批", approved: "已审批",
  completed: "已完成", failed: "处理失败", incomplete: "未完成", superseded: "已被替代",
};
const changeLabel = {
  add: "新增知识", delete: "删除旧知识", archive: "归档知识", modify: "修改知识",
};
function decisionForm() {
  return { decisions: [...document.querySelectorAll("[data-choice]")].map(input => ({
    item: Number(input.dataset.choice), approved: input.checked,
  })) };
}
async function renderReport(p, requested, top, view) {
  const r = requested ? await api("/runs/" + encodeURIComponent(requested)) : null;
  if (view !== session.view) return;
  report = r?.project === p.id ? r : null;
  if (report?.status === "superseded") {
    $("main").innerHTML = top + permissionNote("此报告已失效", "请返回「项目知识」重新分析。");
    return;
  }
  const items = report?.suggestions || [];
  const canSubmit = p.can_approve && report?.status === "ready" && report.id === p.current_run;
  const draft = JSON.parse(sessionStorage.getItem("review." + report?.id) || "[]");
  const selected = new Set(report?.decisions ? report.decisions.filter(item => item.approved).map(item => item.item) : draft);
  const cards = items.map((item, index) => `<article class="suggestion">
    <label><input type="checkbox" data-choice="${index}" ${selected.has(index) ? "checked" : ""} ${canSubmit ? "" : "disabled"}>
    <span class="change-type" data-type="${esc(item.action)}">${esc(changeLabel[item.action])}</span>
    <b>${esc(item.title)}</b></label><p>${esc(item.reason)}</p></article>`).join("");
  const empty = report?.status === "ready" ? "本次分析没有需要沉淀的知识。"
    : report ? runLabel[report.status] : "暂无待审批的知识变更。";
  $("main").innerHTML = top
    + (!p.can_approve && items.length ? permissionNote("仅可审阅", "提交决定需要审批发布权限。") : "")
    + `<section class="sheet review-sheet" aria-label="知识变更">${cards || `<p class="review-empty">${esc(empty)}</p>`}
       ${canSubmit ? `<div class="actions review-decision"><span data-tally aria-live="polite"></span>
       ${button("提交审批", "approve")}</div>` : ""}</section>`;
  updateDecision();
}
export async function renderView(parts, view) {
  const area = parts[0];
  currentId = parts[1] || "";
  const list = await api("/projects");
  if (view !== session.view) return;
  const total = list.reduce((n, item) => n + (item.can_approve ? item.pending : 0), 0);
  if (total) {
    const approvals = $("nav").querySelector('[href="#projects"]');
    approvals.setAttribute("aria-label", `变更审批，${total} 条待审批`);
    approvals.insertAdjacentHTML("beforeend", `<b class="badge" aria-hidden="true">${total}</b>`);
  }
  if (area === "setup") {
    $("title").textContent = "接入指南";
    $("main").innerHTML =
      `<section class="sheet"><h2>连接本机 Codex</h2><p>在开发电脑上的 Codex 中执行以下安装提示词，完成后到 Gateway 核对设备码并授权。</p>
    <textarea id="install-prompt" rows="5" readonly></textarea><div class="actions">${button("复制提示词", "copyInstall", true)}<a href="http://127.0.0.1:17867/">打开本机 Gateway</a></div></section>`;
    $("install-prompt").value =
      "请从 https://github.com/HappyThis/dev-context 获取 DevContext，核对官方 Release；如未发布适合本机的安装包，请按 README 从源码构建 Gateway。用 scripts/install_plugin.py 安装 Codex 插件，启动 Gateway，让我在浏览器核对设备码并授权，然后验证 MCP 与 Hooks。";
    return;
  }
  if (area === "device") {
    $("title").textContent = "授权本机 Gateway";
    $("main").innerHTML =
      `<section class="sheet"><h2>确认设备码</h2><p class="result">${esc(parts[1])}</p><p>请核对 Gateway 显示的设备码，再授权这台电脑为当前组织上报轨迹和检索知识。</p>${button("确认授权", "pairDevice", true)}</section>`;
    return;
  }
  if (area === "account") {
    $("title").textContent = "我的账号";
    $("main").innerHTML =
      `<section class="sheet">${esc(session.account.email)}<div class="actions">${button("修改密码", "password")}${button("退出", "logout")}</div></section>`;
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
  const canReview = ["review", "approve"].includes(p.access);
  detailHeading(projectName(p.remote), "#projects", "返回变更审批列表");
  const top = `<div class="bar"><nav class="tabs" aria-label="项目视图">
    <a href="${link(p.id, "report")}" ${review ? 'aria-current="page"' : ""}>变更审批</a>
    <a href="${link(p.id)}" ${!review ? 'aria-current="page"' : ""}>项目知识</a>
    </nav>${!review && canReview ? `<div class="analysis-controls"><p id="analysis-status" role="status" hidden></p><div class="actions">${button("按时间分析", "analyzeByTime")}${button("立即分析", "analyze")}</div></div>` : ""}</div>`;
  if (review) {
    if (canReview) await renderReport(p, parts[3] || p.current_run, top, view);
    else $("main").innerHTML = top + permissionNote("暂无变更审阅权限", "查看知识变更需要审阅权限。");
    return;
  }
  const [knowledge, chat] = await Promise.all([
    api("/projects/" + p.id + "/knowledge"),
    canReview ? api("/projects/" + p.id + "/chat") : [],
  ]);
  if (view !== session.view) return;
  const { files } = knowledge;
  head = knowledge.head;
  activeFile = decodeURIComponent(parts[3] || "index.md");
  const chatHistory = chat.map(turn => {
    const proposal = turn.has_report ? `<a href="${runLink(p.id, turn.id)}">查看审批报告</a>` : "";
    return `<div class="chat-turn"><p><b>你</b> · ${esc(turn.request.path)}<br>${esc(turn.request.message)}</p>
      <p><b>Agent</b><br>${esc(turn.reply?.message || runLabel[turn.status])}</p>${proposal}</div>`;
  }).join("");
  const paths = [...new Set(["index.md", ...Object.keys(files)])].sort();
  $("main").innerHTML = top
    + (!canReview ? permissionNote("只读知识", "查看变更和使用项目 Agent 需要审阅权限。") : "")
    + `<div class="workspace${canReview ? "" : " single-pane"}">${libraryReader(paths, activeFile, link(p.id), {customer: true})}
      ${canReview ? `<section class="chatpane"><h2>Agent 对话</h2><div class="chat-history">${chatHistory}</div>
      <div class="chat-compose"><label>当前文件 · ${esc(activeFile)}<textarea id="message" rows="3" placeholder="询问知识、分析轨迹或提出修改…"></textarea></label>
      <p id="chat-status" role="status" hidden></p>
      ${button("发送", "chat", true)}</div></section>` : ""}</div>`;
  $("preview").replaceChildren(markdown(files[activeFile] || "暂无知识正文。", files, link(p.id), activeFile));
  const pending = chat.findLast(turn => ["running", "queued"].includes(turn.status));
  if (p.active_run) watch(p.active_run, "analysis");
  else if (pending) watch(pending.id, "chat");
}

function watch(id, kind) {
  stream?.close();
  const source = new EventSource("/api/runs/" + id + "/stream");
  stream = source;
  const project = currentId;
  const status = $(kind === "analysis" ? "analysis-status" : "chat-status");
  if (status) {
    status.hidden = false;
    status.textContent = kind === "analysis" ? "正在分析，完成后会显示待审批的知识变更。" : "Agent 正在处理消息。";
  }
  if (kind === "analysis") {
    document.querySelectorAll('[data-act="analyze"], [data-act="analyzeByTime"]').forEach(button => button.disabled = true);
  }
  source.addEventListener("access-revoked", () => { source.close(); if (source === stream) session.render(); });
  source.addEventListener("end", async () => {
    source.close();
    try {
      const run = await api("/runs/" + id);
      if (source !== stream || currentId !== project) return;
      if (run.kind === "analysis" && run.status === "ready") location.hash = runLink(project, id);
      else await session.render();
      if (run.status === "failed") notice("处理失败，请重试。");
      if (run.status === "incomplete") notice("任务未能完成，请重试。");
    } catch (error) {
      notice(error.message);
    }
  });
}

function updateDecision() {
  const submit = document.querySelector('[data-act="approve"]');
  if (!submit) return;
  const { decisions } = decisionForm();
  const accepted = decisions.filter(item => item.approved).length;
  const rejected = decisions.length - accepted;
  document.querySelector("[data-tally]").textContent = decisions.length ? `将采纳 ${accepted} 条，反对 ${rejected} 条` : "";
  submit.textContent = decisions.length ? (accepted ? "提交审批" : "提交全部反对") : "确认完成";
  submit.classList.toggle("primary", accepted > 0);
}
document.addEventListener("change", event => {
  if (event.target.dataset.choice === undefined) return;
  updateDecision();
  sessionStorage.setItem("review." + report.id,
    JSON.stringify(decisionForm().decisions.filter(item => item.approved).map(item => item.item)));
});
export async function handleAction(a) {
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
    await api("/runs/" + report.id + "/approve", "POST", decisionForm());
    sessionStorage.removeItem("review." + report.id);
    session.render();
  }
  const originView = session.view;
  if (a === "analyze") {
    const run = await api("/projects/" + currentId + "/analyze", "POST", {});
    if (originView !== session.view) return;
    watch(run.id, "analysis");
  }
  if (a === "analyzeByTime") {
    const project = currentId;
    ask("按事件发生时间分析", [["from", "开始时间（含）", "datetime-local"], ["to", "结束时间（不含）", "datetime-local"]], async range => {
      await api("/projects/" + project + "/analyze", "POST", {
        occurred_from: new Date(range.from).toISOString(),
        occurred_to: new Date(range.to).toISOString(),
      });
      notice("已创建时间范围分析");
    });
  }
  if (a === "chat") {
    const message = $("message").value.trim();
    if (!message) return;
    const run = await api("/projects/" + currentId + "/chat", "POST", {
      baseline: head, path: activeFile, message,
    });
    if (originView !== session.view) return;
    watch(run.id, "chat");
    $("message").value = "";
  }
}

let checkingAccess = false;
async function refreshAccess() {
  if (checkingAccess || !displayedAccess || document.hidden) return;
  checkingAccess = true;
  const view = session.view;
  try {
    const list = await api("/projects");
    if (view === session.view && list.find(p => p.id === currentId)?.access !== displayedAccess) {
      $("main").replaceChildren();
      await session.render();
    }
  } catch (error) {
    if (view === session.view) notice(error.message);
  } finally {
    checkingAccess = false;
  }
}
window.addEventListener("focus", refreshAccess);
document.addEventListener("visibilitychange", refreshAccess);
setInterval(refreshAccess, 15000);
