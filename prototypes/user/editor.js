"use strict";

let editingDocumentKey = null;
window.addEventListener("hashchange",()=>{editingDocumentKey=null});
function openDraft(ctx) {
  return JSON.parse(sessionStorage.getItem(ctx.key) || "null") ||
    {base:ctx.files.get(ctx.path), text:ctx.files.get(ctx.path)};
}
function writeDraft(ctx,draft) {
  sessionStorage.setItem(ctx.key,JSON.stringify(draft));
}
function editorLines(text) {
  return Array.from({length:text.split("\n").length},(_,i)=>i+1).join("\n");
}
function editorPanel(ctx) {
  const draft=openDraft(ctx), changed=draft.text!==draft.base, preview=editingDocumentKey!==ctx.key;
  return `<article class="document ide-document"><div class="doc-toolbar"><div class="doc-path">${icon("file")}<span>${escape(ctx.path)}</span></div>
    <div class="doc-actions"><button class="btn" data-doc="toggleEditor">${preview?"编辑":"预览"}</button>
    <button class="btn primary" data-doc="save" ${changed?"":"disabled"}>保存</button></div></div>
    ${preview?`<div class="doc-body">${markdownView(draft.text,ctx.id,ctx.files)}</div>`:`<div class="source-area"><pre id="line-numbers" aria-hidden="true">${editorLines(draft.text)}</pre><textarea id="markdown" aria-label="Markdown 编辑器" wrap="off" spellcheck="false">${escape(draft.text)}</textarea></div>`}
    <footer class="editor-status"><span>Markdown</span><span id="save-state">${changed?"未保存":"已保存"}</span>
    ${draft.undoText!==undefined?`<button data-doc="undoAgent">撤销对话修改</button>`:""}</footer></article>`;
}
function extractValue(value) {
  const trimmed=value.trim();
  for (const [left,right] of [["「","」"],["“","”"],['"','"'],["‘","’"]]) {
    if(trimmed.startsWith(left)&&trimmed.endsWith(right))return trimmed.slice(1,-1);
  }
  return trimmed;
}
// The prototype can execute explicit edits without a connected language model.
function interpretEdit(request,source) {
  const instruction=request.trim().replace(/^(?:请你|请|帮我)\s*/,"");
  const title=instruction.match(/^(?:把|将)?(?:当前文件的?|文档的?|一级)?标题(?:修改为|修改成|改为|改成|换成|设为|设置为)\s*[：:]?\s*([\s\S]+)$/);
  if(title){
    const heading="# "+extractValue(title[1]).replace(/\n/g," ");
    const text=/^# [^\n]*$/m.test(source)?source.replace(/^# [^\n]*$/m,()=>heading):heading+"\n\n"+source;
    return {text,reply:"已修改文档标题。"};
  }
  const replace=instruction.match(/^(?:把|将|替换)\s*(.+?)\s*(?:替换成|替换为|改为|改成|换成)\s*([\s\S]+)$/);
  if(replace){
    const before=extractValue(replace[1]),after=extractValue(replace[2]);
    if(!before || !source.includes(before))return {reply:"当前文件里没有找到这段原文，请从左侧复制要替换的文字。"};
    if(source.indexOf(before)!==source.lastIndexOf(before))return {reply:"原文出现了多次。请带上前后文，指定要修改的那一处。"};
    return {text:source.replace(before,()=>after),reply:"已替换指定的原文。"};
  }
  const append=instruction.match(/^(?:(?:在|向)(?:文档|文件)?(?:末尾|结尾|最后|中))?(?:追加|补充|添加|加上)(?:一条|一句|一段|以下内容|说明)?\s*[：:]\s*([\s\S]+)$/);
  if(append)return {text:source.trimEnd()+"\n\n"+extractValue(append[1])+"\n",reply:"已在文件末尾补充内容。"};
  return {reply:"本地改稿支持改标题、替换原文和追加内容。可以发送「把标题改为接口迁移说明」，或「补充：仅在测试环境使用此入口」。"};
}
function applyChatEdit(ctx,instruction) {
  const draft=openDraft(ctx);
  const edit=interpretEdit(instruction,draft.text);
  appendChat(ctx.id,{kind:"message",path:ctx.path,text:instruction});
  if(edit.text===undefined || edit.text===draft.text){
    appendChat(ctx.id,{kind:"reply",path:ctx.path,text:edit.text===draft.text?"文件已经是这个内容。":edit.reply});
    return;
  }
  writeDraft(ctx,{...draft,text:edit.text,undoText:draft.text});
  appendChat(ctx.id,{kind:"edit",path:ctx.path,text:edit.reply+" 可在左侧保存。",...changedText(draft.text,edit.text)});
}
document.addEventListener("scroll",event=>{
  if(event.target.id==="markdown" && $("line-numbers"))$("line-numbers").scrollTop=event.target.scrollTop;
},true);
