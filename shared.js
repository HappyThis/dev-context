"use strict";
const $ = id => document.getElementById(id);
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const reportItems = [
 {type:"新增",title:"接口迁移期间保留 order_id",why:"结算系统仍使用该字段对账。",trace:218,quote:"结算还在用 order_id 对账，这次迁移先保留这个字段。"},
 {type:"修改",title:"测试回调按商户号查日志",why:"回调由共享网关接收，订单服务日志缺少这段记录。",trace:254,quote:"这条回调走共享网关。用测试商户号查网关日志就能找到。"},
 {type:"归档",title:"移出旧联调入口说明",why:"测试流量已全部切到新入口。",trace:289,quote:"旧入口已经下线，可以移掉联调文档里的旧地址了。"}
];
const primaryOrg="org-demo";
const seedEmail="lin@example.com";
// Local UI fixtures mirror a Codex project and its configured directory roots.
const projectFixtures = [
  {id:"codex-order", name:"订单联调", roots:[
    {path:"~/work/order-service", remote:"https://git.example.com/payments/order-service.git", projectId:"payments/order-service"},
    {path:"~/work/billing-api", remote:"https://git.example.com/payments/billing-api.git", projectId:"payments/billing-api"},
    {path:"~/work/notes", remote:null}
  ]},
  {id:"codex-console", name:"运营控制台", roots:[
    {path:"~/work/ops-console", remote:"https://git.example.com/platform/ops-console.git", projectId:"platform/ops-console"}
  ]}
];
function hasRemote(repo) {
  return typeof repo?.remote === "string" && repo.remote.trim().length > 0;
}
function repositories(project) {
  const unique = new Map();
  for (const root of project.roots || []) {
    if (hasRemote(root) && !unique.has(root.remote)) unique.set(root.remote,root);
  }
  return [...unique.values()];
}
function uploadRecord(project, trace, time, status, collectedBytes, collectedAt) {
  const mounted = repositories(project);
  if (!mounted.length) return null;
  return {time, collectedBytes, collectedAt, type:"上报", text:`${project.name} · 会话轨迹 #${trace}`, status,
    codexProjectId:project.id, codexProjectName:project.name, trace,
    mounted_repositories:mounted.map(({remote,projectId})=>({remote,projectId}))};
}
const defaults={
 orgs:[{id:primaryOrg,name:"青禾研发",users:[{email:seedEmail}]}],
 gateway:seedEmail, customer:seedEmail,
 gatewayHealth:{ingest:"ok",server:"ok"},
 projects:structuredClone(projectFixtures),
 logs:[
 uploadRecord(projectFixtures[0],300,"10:42","已送达",1572864,"2026-12-03T10:41:54+08:00"),
 {time:"10:40",type:"检索",text:"order-service · 接口兼容约束",status:"已返回"},
 uploadRecord(projectFixtures[0],299,"10:36","待重试",786432,"2026-12-03T10:35:18+08:00")],
 report:{version:12,reviewed:false,revision:1,through:300,accepted:[],feedback:[]},
 knowledge:[{name:"旧联调入口说明",detail:"迁移过渡期可使用旧测试入口。"}]
};
const storageKey="devcontext.frontend.demo.1";
let state;
try{state=JSON.parse(localStorage.getItem(storageKey))||structuredClone(defaults)}catch{state=structuredClone(defaults)}
function orgOf(email){return state.orgs.find(o=>o.users.some(u=>u.email===email))}
function customerAccount(email) {
  return orgOf(email)?.users.find(user => user.email === email);
}
function clearDisabledSessions() {
  for (const target of ["customer","gateway"]) {
    if (customerAccount(state[target])?.disabled) state[target] = null;
  }
}

let toastTimer, modalAction, lastFocus;
const snapshot = {};
for (const key of Object.keys(defaults).concat("gatewayTenant")) {
  const saved = localStorage.getItem(storageKey + "." + key);
  if (saved !== null) state[key] = JSON.parse(saved);
}
state.gatewayTenant ??= primaryOrg;
for (const [key,value] of Object.entries(state)) snapshot[key] = JSON.stringify(value);
clearDisabledSessions();
// Migrate folder-only demo data to the Codex project structure.
if (state.projects.some(project=>!Array.isArray(project.roots))) {
  const legacy=state.projects;
  state.projects=structuredClone(projectFixtures);
  for(const old of legacy){
    if(old.path && !projectFixtures.some(project=>project.roots.some(root=>root.path===old.path))){
      state.projects.push({id:"legacy:"+old.path,name:old.name,roots:[{path:old.path,remote:null}]});
    }
  }
  save();
}
function save() {
  for (const [key,value] of Object.entries(state)) {
    const json = JSON.stringify(value);
    if (snapshot[key] === json) continue;
    localStorage.setItem(storageKey + "." + key, json);
    snapshot[key] = json;
  }
}
state.gatewayHealth ??= structuredClone(defaults.gatewayHealth);
for(const log of state.logs) {
  const fixture=defaults.logs.find(item=>item.type==="上报" && item.codexProjectId===log.codexProjectId && item.trace===log.trace && item.time===log.time);
  if(fixture && log.collectedBytes==null && log.collectedAt==null){
    log.collectedBytes=fixture.collectedBytes;
    log.collectedAt=fixture.collectedAt;
  }
}
window.addEventListener("storage", event => {
  if (!event.key?.startsWith(storageKey + ".") || event.newValue === null) return;
  const target = document.body.dataset.session;
  const previousSession = state[target];
  const key = event.key.slice(storageKey.length + 1);
  state[key] = JSON.parse(event.newValue);
  snapshot[key] = event.newValue;
  clearDisabledSessions();
  if (previousSession && !state[target] && customerAccount(previousSession)?.disabled) {
    if ($("dialog").open) closeDialog();
    toast("账号已停用，请联系平台管理员。");
  }
  render();
});
function localPage(pages) {
  return pages.includes(location.hash.slice(1)) ? location.hash.slice(1) : pages[0];
}
function navigation(items, active) {
  return items.map(([key,label]) => `<a href="#${key}" ${key === active ? 'aria-current="page"' : ""}>${label}</a>`).join("");
}
function toast(msg){$("toast").textContent=msg;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").textContent="",3200)}
const iconPaths = {
  user:'<circle cx="12" cy="8" r="3.5"/><path d="M4.5 21v-2a7.5 7.5 0 0 1 15 0v2"/>',
  folder:'<path d="M3 7V5h6l2 2h10v12H3z"/>',
  device:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  file:'<path d="M5 3h9l5 5v13H5zM14 3v5h5M8 12h8m-8 4h6"/>',
  building:'<path d="M4 21V5l12-2v18m0-13h4v13M2 21h20M8 8h1m2 0h1m-4 4h1m2 0h1m-4 4h1m2 0h1"/>',
  evidence:'<path d="M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4"/>'
};
function icon(name) {
  return `<svg class="ui-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
}
function btn(label,act,primary=false,attr=""){return `<button class="btn${primary?" primary":""}" data-act="${act}" ${attr}>${label}</button>`}
function empty(text,hint=""){return `<p class="empty">${escape(text)}${hint?`<small>${escape(hint)}</small>`:""}</p>`}
function field(label,name,type="text",extra=""){return `<label class="field">${label}<input required name="${name}" type="${type}" ${extra}></label>`}
function dialog(title,body,button,handler){
  const modal = $("dialog");
  if (!modal.open) lastFocus = document.activeElement;
  $("cancel").hidden = false;
  $("dialogtitle").textContent = title;
  $("fields").innerHTML = body;
  $("confirm").textContent = button;
  $("error").textContent = "";
  modalAction = handler;
  if (!modal.open) modal.showModal();
  $("fields").querySelector("input,textarea")?.focus();
}
function renderWithFocus(previous = document.activeElement) {
  const attrs = ["data-act", "data-i", "data-value", "href"];
  const selector = previous?.id ? "#" + CSS.escape(previous.id) :
    attrs.filter(name => previous?.hasAttribute(name))
      .map(name => "[" + name + "=" + CSS.escape(previous.getAttribute(name)) + "]").join("");
  render();
  if (selector) document.querySelector(selector)?.focus({preventScroll:true});
}
function closeDialog(){$("dialog").close();if(lastFocus?.isConnected)lastFocus.focus()}
$("close").onclick=$("cancel").onclick=closeDialog;
$("form").onsubmit=async e=>{e.preventDefault();if($("confirm").disabled)return;$("confirm").disabled=true;try{const error=await modalAction(new FormData(e.target));if(error===false){$("error").textContent="";return}if(error){$("error").textContent=error;return}save();closeDialog();renderWithFocus(lastFocus)}catch{$("error").textContent="操作未完成，请重新尝试。"}finally{$("confirm").disabled=false}};
async function hash(pass,salt){const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(salt+pass));return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("")}
function login(target) {
  const isGateway = target === "gateway";
  dialog(isGateway ? "登录并授权本机" : "登录用户后台",
    '<p class="sub">内置演示账号 lin@example.com，密码 demo1234。请仅使用演示凭据。</p>'
    + field("登录邮箱","email","email",`value="${seedEmail}"`)
    + field("密码","pw","password",'autocomplete="off"'),
    isGateway ? "登录并授权" : "登录", async form => {
      const email = form.get("email").trim().toLowerCase();
      const password = form.get("pw");
      const user = customerAccount(email);
      if (!user) return "邮箱或密码有误。";
      const valid = user.salt ? await hash(password,user.salt) === user.digest : email === seedEmail && password === "demo1234";
      const current = customerAccount(email);
      if (!valid || !current || current.digest !== user.digest) return "邮箱或密码有误。";
      if (current.disabled) return "此账号已停用，请联系平台管理员。";
      if (isGateway) {
        const org = orgOf(email);
        if (state.gatewayTenant !== undefined && state.gatewayTenant !== org.id) {
          state.logs = [];
          state.projects = structuredClone(projectFixtures);
        }
        state.gatewayTenant = org.id;
      }
      state[target] = email;
      toast(isGateway ? "本机已获授权" : "已进入所属组织");
    });
}

document.querySelector(".skip").addEventListener("click",event=>{event.preventDefault();$("main").focus()});
