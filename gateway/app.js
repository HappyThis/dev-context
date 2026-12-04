const reposPerPage = 5;
const activitiesPerPage = 8;
let repoPage = 1;
let activityPage = 1;
let repoQuery = "";

function pageCount(count, size) {
  return Math.max(1, Math.ceil(count / size));
}
function pager(label, action, page, pages) {
  if (pages <= 1) return "";
  return `<nav class="list-pages" aria-label="${label}分页">
    ${btn("上一页",action,false,`data-value="prev" aria-label="${label}上一页" ${page === 1 ? "disabled" : ""}`)}
    <span aria-live="polite">${page} / ${pages}</span>
    ${btn("下一页",action,false,`data-value="next" aria-label="${label}下一页" ${page === pages ? "disabled" : ""}`)}
  </nav>`;
}

function backendLoginStatus() {
  const account = state.gateway;
  return `<section class="backend-session" aria-label="分析后端登录状态">
    ${account ? `<span class="session-account">${escape(account)}</span>` : btn("登录","gatewayLogin")}
  </section>`;
}
function connectionNotices() {
  const issues = [];
  if (!navigator.onLine) issues.push("本机网络离线");
  if (state.gatewayHealth?.ingest === "error") issues.push("Codex 采集连接异常");
  if (state.gatewayHealth?.server === "error") issues.push("分析后端连接异常");
  const pending = state.logs.filter(log => log.type === "上报" && log.status === "待重试").length;
  if (!issues.length && !pending) return "";
  return `<div class="transfer-notices" aria-label="传输提醒">
    ${issues.length ? `<span>${issues.join(" · ")}</span>` : ""}
    ${pending ? `<button class="pending-link" data-act="pending">${pending} 条上报待重试 →</button>` : ""}
  </div>`;
}
function bytesLabel(bytes) {
  if(bytes < 1024) return bytes+" B";
  if(bytes < 1024*1024) return (bytes/1024).toLocaleString("zh-CN",{maximumFractionDigits:1})+" KiB";
  return (bytes/(1024*1024)).toLocaleString("zh-CN",{maximumFractionDigits:2})+" MiB";
}
function collectedTime(iso) {
  return new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(new Date(iso));
}
function summarizeCollection() {
  const rows=new Map(), seen=new Set();
  let bytes=0,unknown=false;
  function entry(repo) {
    if(!rows.has(repo.remote)) rows.set(repo.remote,{repo,active:false,projects:new Set(),count:0,bytes:0,unknown:false,latest:null});
    return rows.get(repo.remote);
  }
  for(const project of state.projects){
    for(const repo of repositories(project)){
      const item=entry(repo);
      item.active = true;
      item.projects.add(project.name);
    }
  }
  for(const log of state.logs){
    if(log.type!=="上报") continue;
    if(!log.mounted_repositories?.some(hasRemote)) continue;
    const key=JSON.stringify([log.codexProjectId,log.trace]);
    if(seen.has(key))continue;
    seen.add(key);
    const hasSize=Number.isFinite(log.collectedBytes);
    if(hasSize)bytes+=log.collectedBytes;
    else unknown=true;
    const remotes=new Set();
    for(const repo of log.mounted_repositories){
      if(!hasRemote(repo) || remotes.has(repo.remote))continue;
      remotes.add(repo.remote);
      const item=entry(repo);
      if(log.codexProjectName)item.projects.add(log.codexProjectName);
      item.count++;
      if(hasSize)item.bytes+=log.collectedBytes;
      else item.unknown=true;
      if(log.collectedAt && (!item.latest || Date.parse(log.collectedAt)>Date.parse(item.latest)))item.latest=log.collectedAt;
    }
  }
  const ordered = [...rows.values()].sort((a,b) =>
    (Date.parse(b.latest)||0) - (Date.parse(a.latest)||0) ||
    Number(b.active)-Number(a.active) || a.repo.remote.localeCompare(b.repo.remote)
  );
  return {rows:ordered,count:seen.size,bytes,unknown};
}
function repoResults(allRows) {
  const query = repoQuery.trim().toLowerCase();
  const matches = allRows.filter(item =>
    item.repo.remote.toLowerCase().includes(query) ||
    [...item.projects].some(name => name.toLowerCase().includes(query))
  );
  const pages = pageCount(matches.length, reposPerPage);
  repoPage = Math.min(repoPage,pages);
  if (!matches.length) return empty(query ? "没有匹配的仓库或项目。" : "暂无带 Git 远程地址的仓库。", query ? "" : "在 Codex 项目里挂载带 Git 远程地址的目录后，这里会显示采集情况。");
  const start = (repoPage-1)*reposPerPage;
  const rows = matches.slice(start,start+reposPerPage).map(item=>{
    const {repo}=item;
    const label=repo.remote.replace(/\.git$/i,"").split(/[/:]/).pop();
    return `<tr><th scope="row"><strong>${escape(label)}</strong><small>${escape([...item.projects].join("、"))}</small></th>
      <td class="num">${item.count}</td><td class="num">${item.unknown?"未记录":bytesLabel(item.bytes)}</td>
      <td class="stamp">${item.latest?`<time datetime="${escape(item.latest)}">${collectedTime(item.latest)}</time>`:item.count?"未记录":"尚未采集"}</td></tr>`;
  }).join("");
  return `<div class="repo-table"><table aria-label="各仓库采集情况"><thead><tr><th>仓库 / Codex 项目</th><th>关联轨迹</th><th>关联数据量</th><th>最近采集时间</th></tr></thead><tbody>${rows}</tbody></table></div>${pager("仓库","repoPage",repoPage,pages)}`;
}
function collectionTable(totals) {
  const search = totals.rows.length > reposPerPage || repoQuery
    ? `<input id="repo-search" type="search" aria-label="搜索仓库或项目" placeholder="搜索仓库或项目" value="${escape(repoQuery)}">` : "";
  return `<section class="collection"><div class="block-title"><div>
    <p class="collection-summary">已采集 ${totals.rows.filter(item=>item.count>0).length} 个仓库 · ${totals.count} 条轨迹 · 总采集量 ${totals.unknown?"未记录":bytesLabel(totals.bytes)}</p></div>
    ${search}</div><div id="repo-results">${repoResults(totals.rows)}</div></section>`;
}
function canUpload() {
  return Boolean(state.gateway && navigator.onLine && state.gatewayHealth?.server!=="error");
}
function logs() {
  const pages = pageCount(state.logs.length, activitiesPerPage);
  activityPage = Math.min(activityPage,pages);
  const start = (activityPage-1)*activitiesPerPage;
  const records = state.logs.slice(start,start+activitiesPerPage);
  const rows = records.map((l,offset) => {
    const index = start+offset;
    const failed = l.status==="待重试";
    return `<div class="activity-row" id="event-${index}" tabindex="-1"><time>${escape(l.time)}</time><span class="event-type">${icon(l.type==="检索"?"search":"upload")}${escape(l.type)}</span><span class="event-desc">${l.type==="上报"?`<button class="log-detail" data-act="uploadDetail" data-i="${index}">${escape(l.text)} <span aria-hidden="true">↗</span></button>${Array.isArray(l.mounted_repositories)?`<small>关联 ${l.mounted_repositories.length} 个仓库</small>`:""}`:escape(l.text)}</span><span class="event-result ${failed?"failed":""}">${escape(l.status)}</span><span>${failed && l.mounted_repositories?.some(hasRemote)?btn("重试","retry",false,`data-i="${index}" ${canUpload()?"":"disabled title=\"恢复连接后可重试\""}`):""}</span></div>`;
  }).join("");
  return `<section class="activity" id="activity" tabindex="-1">
    ${rows || empty("暂无活动记录。","上报和检索都会在这里留下记录。")}${pager("活动","activityPage",activityPage,pages)}</section>`;
}
function repositoryList(repos) {
  return `<ul class="mounted-list">${repos.map(repo=>{
    const name = repo.remote.replace(/\.git$/i,"").split(/[/:]/).pop();
    return `<li>${icon("folder")}<span><strong>${escape(name)}</strong><code>${escape(repo.remote)}</code></span></li>`;
  }).join("")}</ul>`;
}
function showUpload(index) {
  const log = state.logs[index];
  const snapshot = log.mounted_repositories;
  const body = Array.isArray(snapshot)
    ? `<p class="scope-help">${escape(log.codexProjectName)} · 会话轨迹 #${escape(log.trace)} · ${escape(log.status)}</p>
       ${log.collectedAt?`<p class="scope-help">采集时间 ${collectedTime(log.collectedAt)} · 数据量 ${Number.isFinite(log.collectedBytes)?bytesLabel(log.collectedBytes):"未记录"}</p>`:""}
       <h3>采集时挂载的仓库（${snapshot.length}）</h3>${repositoryList(snapshot)}`
    : empty("这条历史记录没有保存仓库快照。");
  dialog("轨迹上报详情",body,"关闭",()=>{});
  $("cancel").hidden=true;
}
function render(){
  $("health").innerHTML=backendLoginStatus();
  const activityOpen=location.hash==="#logs";
  const activeHash=activityOpen?"#logs":"#overview";
  for(const link of document.querySelectorAll(".gateway-rail a")){
    if(link.hash===activeHash) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  $("view-title").textContent=activityOpen?"最近活动":"仓库采集";
  if(activityOpen){
    $("main").innerHTML=connectionNotices()+logs();
    return;
  }
  const totals=summarizeCollection();
  $("main").innerHTML=connectionNotices()+collectionTable(totals);
  const search=$("repo-search");
  if(search) search.oninput=()=>{
    repoQuery=search.value;
    repoPage=1;
    $("repo-results").innerHTML=repoResults(totals.rows);
  };
}

document.addEventListener("click",e=>{
const b=e.target.closest("[data-act]");if(!b)return;
const a=b.dataset.act,i=Number(b.dataset.i),v=b.dataset.value;
if(a==="repoPage")repoPage=Math.max(1,repoPage+(v==="next"?1:-1));
if(a==="activityPage")activityPage=Math.max(1,activityPage+(v==="next"?1:-1));
if(a==="uploadDetail"){showUpload(i);return}
if(a==="retry"){if(!canUpload() || !state.logs[i]?.mounted_repositories?.some(hasRemote))return;state.logs[i].status="已送达";toast("演示上报已重试成功")}
if(a==="pending"){
  const index=state.logs.findIndex(log=>log.type==="上报" && log.status==="待重试");
  if(index<0)return;
  activityPage=Math.floor(index/activitiesPerPage)+1;
  if(location.hash!=="#logs")history.pushState(null,"","#logs");
  render();
  const row=$("event-"+index);
  row.focus();
  row.scrollIntoView({block:"center"});
  return;
}
if(a==="gatewayLogin"||a==="customerLogin"){login(a==="gatewayLogin"?"gateway":"customer");return}
save();renderWithFocus(b)});
window.addEventListener("online",render);
window.addEventListener("offline",render);
window.addEventListener("hashchange",render);
render();
