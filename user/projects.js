"use strict";

function projectIds() {
  if (!knowledgeForCustomer()) return new Set();
  const ids = new Set(projectFixtures.flatMap(project => repositories(project).map(repo => repo.projectId)));
  for (const entry of state.knowledge) if (entry.projectId && entry.projectId!==environmentLibrary) ids.add(entry.projectId);
  return ids;
}
function projectLink(id,tab="workspace") {
  return "#approvals/"+encodeURIComponent(id)+"/"+tab;
}
function currentProject() {
  const [section,raw,tab]=location.hash.slice(1).split("/");
  if(section!=="approvals" || !raw || !knowledgeForCustomer())return null;
  const id=readPart(raw);
  if(id===environmentLibrary)return {id,tab:"workspace"};
  if(!projectIds().has(id))return null;
  return {id,tab:tab==="workspace"?"workspace":"report"};
}
function pendingCount(id) {
  return id===orderProjectId && !state.report.reviewed ? reportItems.length : 0;
}
function approvalHome() {
  $("view-title").textContent="变更审批";
  const ids=[...projectIds()].sort((a,b)=>pendingCount(b)-pendingCount(a) || a.localeCompare(b));
  if(!ids.length)return empty("当前组织暂无项目。","在 Gateway 里配置带 Git 远程地址的 Codex 项目后，这里会列出它们。");
  return `<div class="project-list">${ids.map(id=>{
    const count=pendingCount(id);
    const parts=id.split("/");
    const name=parts.pop();
    return `<article class="project-row"><a class="repo-entry" href="${projectLink(id,count?"report":"workspace")}" aria-label="${escape(id)}${count?`，${count} 条待审变更`:""}">
      <span class="project-symbol">${icon("folder")}</span><span class="project-name"><small>${escape(parts.join("/"))}</small><strong>${escape(name)}</strong></span>
      ${count?`<b class="pending-count">${count}</b>`:""}<span class="open-project" aria-hidden="true">›</span>
    </a></article>`;
  }).join("")}</div>`;
}
function chatKey(id) {
  return JSON.stringify(["devcontext.project-chat", orgOf(state.customer)?.id, id]);
}
function readChat(id) {
  const saved=JSON.parse(localStorage.getItem(chatKey(id)) || "[]");
  const previous=id===orderProjectId ? state.report.feedback.map(note=>({
    author:"历史反馈",text:[reportItems[note.i]?.title,note.text].filter(Boolean).join(" · ")
  })) : [];
  return [...previous,...saved];
}
function appendChat(id,message) {
  const key=chatKey(id);
  const messages=JSON.parse(localStorage.getItem(key)||"[]");
  messages.push({...message,author:state.customer});
  localStorage.setItem(key,JSON.stringify(messages));
}
function changedText(before,after) {
  const oldLines=before.split("\n"), newLines=after.split("\n");
  let first=0, a=oldLines.length, b=newLines.length;
  while(first<a && first<b && oldLines[first]===newLines[first])first++;
  while(a>first && b>first && oldLines[a-1]===newLines[b-1]){a--;b--}
  return {removed:oldLines.slice(first,a).join("\n"),added:newLines.slice(first,b).join("\n")};
}
function messageDraftKey(ctx) { return ctx.key+".chat"; }
function chatPage(ctx) {
  const messages=readChat(ctx.id);
  const rows=messages.map(m=>{
    const isChange=m.kind==="saved"||m.kind==="created";
    const exists=ctx.files.has(m.path);
    const reference=!m.path?"":exists
      ? `<a class="chat-reference" href="${libraryLink(ctx.id,m.path)}">${icon("file")}${escape(m.path)}</a>`
      : `<span class="chat-reference">${escape(m.path)} · 已归档</span>`;
    const diff=(m.kind==="saved" || m.kind==="edit") ? `<details class="chat-diff"><summary>查看修改</summary>${m.removed?`<pre class="removed">${escape(m.removed)}</pre>`:""}${m.added?`<pre class="added">${escape(m.added)}</pre>`:""}</details>`:"";
    return `<article class="${isChange?"chat-change":"chat-note"}"><small>${m.kind==="reply"||m.kind==="edit"?"本地助手":escape(m.author)}</small>
      ${isChange?`<p>${m.kind==="saved"?"已保存修改":"已创建文件"}</p>`:`<p>${escape(m.text)}</p>`}
      ${reference}${diff}
      </article>`;
  }).join("");
  return `<section class="project-chat"><h2>Agent 对话</h2><div class="chat-history" role="log">${rows||empty("试试「把标题改为接口迁移说明」，左侧会直接显示修改。")}</div>
    <form id="project-message"><label for="chat-text">当前文件 · ${escape(ctx.path)}</label>
    <textarea id="chat-text" name="message" rows="3" placeholder="描述需要修改的内容…" required>${escape(sessionStorage.getItem(messageDraftKey(ctx))||"")}</textarea>
    <div class="chat-actions"><small>本地改稿</small><button class="btn primary">发送</button></div></form></section>`;
}
function projectPage() {
  const project=currentProject();
  if (!project) return approvalHome();
  const {id,tab}=project;
  $("view-title").textContent=id===environmentLibrary?"开发环境":id;
  const links=id===environmentLibrary?[["workspace","项目知识"]]:[["report","变更审批"],["workspace","项目知识"]];
  const navigation=`<div class="project-toolbar"><nav class="project-tabs" aria-label="项目导航"><wa-button-group label="项目视图">
    ${links.map(([key,label])=>`<wa-button size="small" appearance="plain" class="project-view" href="${projectLink(id,key)}" ${key===tab?'aria-current="page"':""}>${label}</wa-button>`).join("")}
    </wa-button-group></nav>${tab==="workspace" && id!==environmentLibrary?'<wa-button size="small" appearance="outlined" data-act="analyze">立即分析</wa-button>':""}</div>`;
  if (tab==="workspace") return navigation+knowledgePage();
  return navigation+(id===orderProjectId?reportPage():empty("当前没有待审批的知识变更。"));
}
document.addEventListener("input",event=>{
  if(event.target.id!=="chat-text")return;
  const ctx=documentContext();
  if(ctx)sessionStorage.setItem(messageDraftKey(ctx),event.target.value);
});
document.addEventListener("submit",event=>{
  if (event.target.id!=="project-message")return;
  event.preventDefault();
  const ctx=documentContext();
  const text=$("chat-text").value.trim();
  if(!ctx || !text)return;
  applyChatEdit(ctx,text);
  sessionStorage.removeItem(messageDraftKey(ctx));
  render();
  const log=document.querySelector(".chat-history");
  log.scrollTop=log.scrollHeight;
  $("chat-text").focus();
});
