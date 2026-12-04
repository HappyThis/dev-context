"use strict";

const orderProjectId = "payments/order-service";
const environmentLibrary = "@environment";
const indexFile = "index.md";
const proposalFiles = ["api/迁移兼容.md", "integration/测试回调.md", "integration/旧联调入口.md"];
const originalPaths = new Map([
  ["旧联调入口说明",proposalFiles[2]], [reportItems[0].title,proposalFiles[0]], [reportItems[1].title,proposalFiles[1]]
]);
const legacyFolders = new Map([["联调","integration"],["接口","api"],["网络","network"],["项目说明","project"]]);
function canonicalPath(path) {
  const parts=path.split("/");
  return parts.map((part,i)=>i<parts.length-1?(legacyFolders.get(part)||part):part).join("/");
}
function documentPath(entry) {
  return canonicalPath(entry.path || originalPaths.get(entry.name) || "project/开发约束.md");
}
function libraryLink(id,path=indexFile) {
  return projectLink(id,"workspace")+"/"+encodeURIComponent(path);
}
function readPart(part) {
  try {return decodeURIComponent(part||"")} catch {return ""}
}
function libraryFiles(id) {
  const files=new Map();
  if(id===environmentLibrary) files.set("network/测试日志平台.md","# 访问测试日志平台\n\n访问测试日志平台前，先接入公司内网。");
  for(const entry of state.knowledge) {
    if((entry.projectId||orderProjectId)!==id)continue;
    const path=documentPath(entry);
    if(typeof entry.markdown==="string") files.set(path,entry.markdown);
    else {
      const section="# "+entry.name+"\n\n"+entry.detail;
      files.set(path,files.has(path)?files.get(path)+"\n\n"+section:section);
    }
  }
  if(!files.has(indexFile)) {
    const title=id===environmentLibrary?"开发环境":id;
    const links=[...files.keys()].map(path=>"- ["+path+"]("+encodeURI(path)+")");
    files.set(indexFile,"# "+title+"\n\n"+(links.join("\n")||"暂无其他知识文件。"));
  }
  return files;
}
function fileTree(files,id,active) {
  const root={folders:new Map(),files:[]};
  const paths=[indexFile,...[...files.keys()].filter(path=>path!==indexFile).sort()];
  for(const path of paths) {
    const parts=path.split("/"),name=parts.pop();
    let node=root;
    for(const part of parts){
      if(!node.folders.has(part))node.folders.set(part,{folders:new Map(),files:[]});
      node=node.folders.get(part);
    }
    node.files.push({name,path});
  }
  function list(node) {
    const leaves=node.files.map(({name,path})=>`<a class="file-link" href="${libraryLink(id,path)}" ${active===path?'aria-current="page"':""}>${icon("file")}<span>${escape(name)}</span></a>`);
    const folders=[...node.folders].map(([name,child])=>`<details class="tree-folder" open><summary>${icon("folder")} ${escape(name)}</summary><div>${list(child)}</div></details>`);
    return [...leaves,...folders].join("");
  }
  return list(root);
}
// Render document text and local knowledge links without accepting raw HTML.
function markdownView(source,id,files) {
  function inline(line) {
    let last=0,out="";
    for(const m of line.matchAll(/\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`/g)){
      out+=escape(line.slice(last,m.index));
      const target=canonicalPath(readPart(m[2]));
      if(m[3])out+="<code>"+escape(m[3])+"</code>";
      else if(files.has(target))out+=`<a href="${libraryLink(id,target)}">${escape(m[1])}</a>`;
      else out+=escape(m[0]);
      last=m.index+m[0].length;
    }
    return out+escape(line.slice(last));
  }
  const blocks=[];let list=[],paragraph=[];
  function flush(){
    if(paragraph.length)blocks.push("<p>"+paragraph.map(inline).join("<br>")+"</p>");
    if(list.length)blocks.push("<ul>"+list.map(x=>"<li>"+inline(x)+"</li>").join("")+"</ul>");
    paragraph=[];list=[];
  }
  for(const line of source.split(/\r?\n/)){
    const heading=line.match(/^(#{1,6})\s+(.+)/);
    if(heading){flush();const level=Math.min(6,heading[1].length+1);blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`)}
    else if(/^[-*] /.test(line)){if(paragraph.length)flush();list.push(line.slice(2))}
    else if(!line.trim())flush();
    else {if(list.length)flush();paragraph.push(line)}
  }
  flush();return blocks.join("")||'<p class="sub">空文档</p>';
}
function documentContext(){
  if(!knowledgeForCustomer())return null;
  const parts=location.hash.slice(1).split("/");
  const [,group]=parts;
  const file=parts[0]==="knowledge"?parts[2]:parts[3];
  const projects=projectIds(),raw=readPart(group);
  const id=projects.has(raw)||raw===environmentLibrary?raw:orderProjectId;
  const files=libraryFiles(id);
  const requested=canonicalPath(readPart(file));
  const path=files.has(requested)?requested:indexFile;
  return {id,files,projects,path,key:JSON.stringify(["dc.kb.draft",orgOf(state.customer).id,state.customer,id,path])};
}
function persistFile(id,path,markdown) {
  const name=markdown.match(/^#\s+(.+)$/m)?.[1]||path.split("/").pop();
  state.knowledge=state.knowledge.filter(entry=>(entry.projectId||orderProjectId)!==id || documentPath(entry)!==path);
  state.knowledge.push({projectId:id,path,name,detail:markdown,markdown});
}
function knowledgePage() {
  const ctx=documentContext();
  if(!ctx)return empty("当前组织还没有已发布的知识。","在变更审批里采纳建议后，对应内容会写入项目知识库。");
  const {id,path,files}=ctx;
  return `<div class="knowledge-workspace"><div class="library"><nav class="file-tree" aria-label="知识文件"><div class="tree-bar"><h2>文件目录</h2><button data-doc="new" title="新建文件" aria-label="新建文件">＋</button></div>${fileTree(files,id,path)}${id===environmentLibrary?"":`<a class="shared-environment" href="${libraryLink(environmentLibrary)}">开发环境知识 ↗</a>`}</nav>
    ${editorPanel(ctx)}</div>${chatPage(ctx)}</div>`;
}
document.addEventListener("input",event=>{
  if(event.target.id!=="markdown")return;
  const ctx=documentContext(),draft=openDraft(ctx);
  draft.text=event.target.value;
  delete draft.undoText;
  writeDraft(ctx,draft);
  $("line-numbers").textContent=editorLines(draft.text);
  $("line-numbers").scrollTop=event.target.scrollTop;
  $("save-state").textContent=draft.text===draft.base?"已保存":"未保存";
  document.querySelector('[data-doc="save"]').disabled=draft.text===draft.base;
  document.querySelector('[data-doc="undoAgent"]')?.remove();
});
document.addEventListener("click",event=>{
  const action=event.target.closest("[data-doc]")?.dataset.doc;
  if(!action)return;
  const ctx=documentContext();
  if(!ctx)return;
  const {id,path,files,key}=ctx;
  if(action==="new"){
    dialog("新建知识文件",field("文件路径","path","text",'placeholder="integration/验收条件.md"')+'<p class="sub">目录使用英文、数字、连字符或下划线，文件名以 .md 结尾。</p>',"创建",form=>{
      const file=form.get("path").trim(),parts=file.split("/"),name=parts.pop();
      if(!/^[^\\/:*?"<>|\x00-\x1f]+\.md$/.test(name)||name.startsWith(".")||parts.some(p=>!/^([a-zA-Z0-9_-]+)$/.test(p)))return "请检查目录和 Markdown 文件名。";
      if(libraryFiles(id).has(file))return "此文件已存在。";
      persistFile(id,file,"# "+name.slice(0,-3)+"\n");
      save();appendChat(id,{kind:"created",path:file});
      location.hash=libraryLink(id,file);toast("已创建文件");
    });return;
  }
  if(action==="toggleEditor"){
    editingDocumentKey=editingDocumentKey===key?null:key;
  }
  if(action==="undoAgent"){
    const draft=openDraft(ctx);
    if(draft.undoText===undefined)return;
    draft.text=draft.undoText;delete draft.undoText;writeDraft(ctx,draft);
    appendChat(id,{kind:"reply",path,text:"已撤销上次对话修改。"});
  }
  if(action==="cancel")sessionStorage.removeItem(key);
  if(action==="save"){
    const draft=JSON.parse(sessionStorage.getItem(key)||"null");
    if(!draft)return;
    if(draft.base!==files.get(path)){
      dialog("文件已更新",'<p>保留草稿可以继续复制或检查改动。重新载入将使用最新保存的正文。</p>',"重新载入",()=>{sessionStorage.removeItem(key)});
      return;
    }
    if(draft.base!==draft.text){
      persistFile(id,path,draft.text);save();
      appendChat(id,{kind:"saved",path,...changedText(draft.base,draft.text)});
    }
    sessionStorage.removeItem(key);editingDocumentKey=null;toast("文件已保存");
  }
  render();
  ($("markdown")||document.querySelector('[data-doc="toggleEditor"]'))?.focus();
});
