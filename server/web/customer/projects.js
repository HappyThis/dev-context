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
let report,
  files = {},
  head = "",
  currentId = "",
  activeFile = "";
const draftKey = () =>
  JSON.stringify(["devcontext.live.draft", session.account.id, currentId, activeFile]);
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
    if (view !== session.view) return;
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
  if (view !== session.view) return;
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
  $("preview").replaceChildren(markdown(d.text || "暂无知识正文。", files, link(currentId)));
  const pending = ch.findLast((x) =>
    ["running", "queued"].includes(x.status),
  );
  if (pending) watch(pending.id, true);
  else if (p.active_run) watch(p.active_run, false);
}

function watch(id, chat) {
  stream?.close();
  const source = new EventSource("/api/runs/" + id + "/stream");
  stream = source;
  const project = currentId;
  source.addEventListener("access-revoked", () => { source.close(); if (source === stream) session.render(); });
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
          session.account.id,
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
      else await session.render();
      if (run.status === "failed") notice("任务失败，请检查运行记录");
    } catch (e) {
      notice(e.message);
    }
  });
}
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
export async function handleAction(a, e) {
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
    await api("/runs/" + report.id + "/approve", "POST", {
      accepted: [...document.querySelectorAll("[data-choice]:checked")].map(
        (x) => Number(x.dataset.choice),
      ),
    });
    session.render();
  }
  const originView = session.view;
  if (a === "analyze") {
    const r = await api("/projects/" + currentId + "/analyze", "POST");
    if (originView !== session.view) return;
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
    if (originView !== session.view) return;
    watch(r.id, true);
    $("message").value = "";
  }
  if (a === "edit") {
    $("draft").hidden = !$("draft").hidden;
    $("preview").hidden = !$("draft").hidden;
    $("preview").replaceChildren(markdown(getDraft().text, files, link(currentId)));
    e.target.closest("button").textContent = $("draft").hidden ? "编辑" : "预览";
    if (!$("draft").hidden) $("draft").focus();
  }
  if (a === "save") {
    const key = draftKey(), draft = getDraft(), view = session.view;
    const result = await api("/projects/" + currentId + "/file", "PUT", {
      baseline: draft.base,
      path: activeFile,
      markdown: getDraft().text,
    });
    const latest = JSON.parse(sessionStorage.getItem(key) || "null");
    if (latest && latest.text !== draft.text) {
      sessionStorage.setItem(key, JSON.stringify({ ...latest, base: result.head }));
    } else sessionStorage.removeItem(key);
    if (session.view === view) session.render();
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
