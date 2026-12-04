let selected = new Set(), draftKey;
// 变更类型对应的语义色：新增=主色，修改=提醒，归档=危险（会移除现有知识）
const typeVariant = {"新增":"brand","修改":"warning","归档":"danger"};
let previousCustomer = state.customer;
function restoreSelection() {
 const key = JSON.stringify(["devcontext.review", state.customer, state.report.revision]);
 if (state.report.reviewed) {
   sessionStorage.removeItem(key);
   selected = new Set(state.report.accepted);
 } else if (key !== draftKey) {
   selected = new Set(JSON.parse(sessionStorage.getItem(key) || "[]"));
 }
 draftKey = key;
}
function knowledgeForCustomer(){return orgOf(state.customer)?.id===primaryOrg}
function pageIntro(title, subtitle, actions="") {
  $("view-title").textContent=title;
  return `<div class="page-intro"><p class="sub">${escape(subtitle)}</p>${actions}</div>`;
}
function reportPage() {
  if (!knowledgeForCustomer()) return empty("这个组织还没有待审建议。","接入 Gateway 并完成一次项目分析后，建议会出现在这里。");
  const r=state.report;
  const items=reportItems.map((item,i)=>{
    const quote=escape(item.quote);
    return `<article class="checkrow review-row">
      <div class="change-cell">
        <input type="checkbox" id="proposal${i}" data-i="${i}" ${selected.has(i)?"checked":""} ${r.reviewed?"disabled":""}>
        <div class="suggestion"><div class="suggestion-title"><label for="proposal${i}">${escape(item.title)}</label><wa-badge pill appearance="filled" variant="${typeVariant[item.type]||"neutral"}">${escape(item.type)}</wa-badge></div>
          <p class="why">${escape(item.why)}</p>
          <p class="affected-file">${icon("file")}<span>${escape(proposalFiles[i])}</span></p>
          ${r.reviewed?`<small>${r.accepted.includes(i)?"已采纳":"已反对"}</small>`:""}
          <details class="reason"><summary>查看依据</summary><blockquote>${quote}</blockquote></details>
        </div>
      </div>
      <blockquote class="inline-evidence" aria-label="建议依据">${quote}</blockquote>
    </article>`;
  }).join("");
  return `<section class="review" aria-label="知识变更审批"><div class="proposals">
    <div class="review-columns"><h2>知识变更</h2><h2>建议依据</h2></div>
    ${items}<div class="foot" id="submitfoot">${submitFoot()}</div></div></section>`;
}
function submitFoot() {
  if(state.report.reviewed) return `<span>审批完成 · 已采纳 ${state.report.accepted.length} 条，已反对 ${reportItems.length-state.report.accepted.length} 条</span><wa-button size="small" appearance="outlined" data-act="toKnowledge">查看生效知识</wa-button>`;
  const count=selected.size, remaining=reportItems.length-count;
  const decision=remaining?`提交后，未勾选的 ${remaining} 条视为反对。`:"提交后，全部建议生效。";
  return `<span aria-live="polite">${decision}</span><wa-button size="small" variant="${count?"brand":"neutral"}" appearance="${count?"accent":"outlined"}" data-act="approve">${count?`采纳选中的 ${count} 条`:"提交全部反对"}</wa-button>`;
}
function userPage(page) {
  if(!state.customer) return pageIntro("用户登录","使用组织账号登录客户工作台。",btn("登录","customerLogin",true));
  if(page==="setup") return setupPage();
  if(page==="account"){
    $("view-title").textContent="我的账号";
    return `<section class="account-sheet"><dl><dt>登录邮箱</dt><dd>${escape(state.customer)}</dd><dt>所属组织</dt><dd>${escape(orgOf(state.customer)?.name)}</dd></dl>${btn("修改密码","changePassword")}</section>`;
  }
  return projectPage();
}
function render(){
 const awaitingSetup = state.customer && !localStorage.getItem(setupDismissalKey(state.customer));
 if (awaitingSetup && (!location.hash || !previousCustomer)) {
   history.replaceState(null,"","#setup");
 }
 previousCustomer = state.customer;
 const [section,group,tab,...tail]=location.hash.slice(1).split("/");
 if(section==="knowledge"){
   history.replaceState(null,"",libraryLink(readPart(group)||orderProjectId,canonicalPath(readPart(tab)||indexFile)));
 } else if(section==="projects"){
   const hash=group?projectLink(readPart(group),tab==="report"?"report":"workspace")+(tail.length?"/"+tail.join("/"):""):"#approvals";
   history.replaceState(null,"",hash);
 }
 const p=["account","setup"].includes(section)?section:"approvals";
 const pendingProjects=[...projectIds()].filter(id=>pendingCount(id)>0);
 const total=pendingProjects.reduce((sum,id)=>sum+pendingCount(id),0);
 restoreSelection();
 $("nav").innerHTML=[["approvals","变更审批","evidence"],["setup","接入指南","device"],["account","我的账号","user"]].map(([key,label,symbol])=>{
   const count=key==="approvals"?total:0;
   const description=count?label+"，"+count+" 条待审批":label;
   return `<a href="#${key}" aria-label="${description}" title="${description}" ${key===p?'aria-current="page"':""}>${icon(symbol)}<span>${label}</span>${count?`<b class="pending-count" aria-hidden="true">${count}</b>`:""}</a>`;
 }).join("");
 $("back-to-approvals").hidden=!currentProject();
 $("workspace").textContent=orgOf(state.customer)?.name||"";
 $("user-email").textContent=state.customer||"未登录";
 $("main").innerHTML=userPage(p);
}
document.addEventListener("change",e=>{if(e.target.matches(".checkrow input")&&!state.report.reviewed){const i=Number(e.target.dataset.i);if(e.target.checked)selected.add(i);else selected.delete(i);sessionStorage.setItem(draftKey,JSON.stringify([...selected]));$("submitfoot").innerHTML=submitFoot()}});
document.addEventListener("click",e=>{
const b=e.target.closest("[data-act]");if(!b)return;
const a=b.dataset.act,i=Number(b.dataset.i),v=b.dataset.value;
if(a==="changePassword"&&state.customer){dialog("修改密码",field("当前密码","old","password")+field("新密码","new","password",'minlength="6" autocomplete="new-password"'),"保存密码",async f=>{const u=orgOf(state.customer).users.find(x=>x.email===state.customer);const ok=u.salt?await hash(f.get("old"),u.salt)===u.digest:f.get("old")==="demo1234";if(!ok)return "当前密码有误。";const salt=crypto.randomUUID(),digest=await hash(f.get("new"),salt);Object.assign(u,{salt,digest});toast("密码已更新")});return}
if(a==="skipSetup" && state.customer){
  localStorage.setItem(setupDismissalKey(state.customer),"true");
  return;
}
if(a==="copySetupPrompt"){copySetupPrompt();return}
if(a==="customerLogin"&&!state.customer){login("customer");return}
if(a==="analyze"){
  const project=currentProject();
  if (!project || project.tab!=="workspace") return;
  const count=pendingCount(project.id);
  const message=count?`当前有 ${count} 条知识变更待审批。`:"当前没有新的待审批变更。";
  dialog("项目分析",`<p>${escape(project.id)}</p><p class="sub">${message}</p>`,count?"去审批":"完成",()=>{
    if(count)location.hash=projectLink(project.id,"report");
  });
  $("cancel").hidden=true;
  return;
}
if(a==="approve"&&currentProject()?.id===orderProjectId&&currentProject().tab==="report"&&!state.report.reviewed){const r=state.report;r.accepted=[...selected];r.reviewed=true;if(selected.size)r.version+=1;if(selected.has(2))state.knowledge=state.knowledge.filter(k=>(k.projectId||orderProjectId)!==orderProjectId||documentPath(k)!==proposalFiles[2]);[0,1].filter(n=>selected.has(n)).forEach(n=>state.knowledge.push({projectId:orderProjectId,path:proposalFiles[n],name:reportItems[n].title,detail:reportItems[n].why}));toast(selected.size?"已更新项目知识库":"已提交，全部建议记为反对")}
if(a==="toKnowledge"){location.hash=libraryLink(orderProjectId);return}
save();renderWithFocus(b)});
window.addEventListener("hashchange",render); render();
