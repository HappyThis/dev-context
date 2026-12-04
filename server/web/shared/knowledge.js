import { $, button, esc } from "./ui.js";

export function libraryLabel(remote, pending = 0) {
  const parts = projectName(remote).split("/");
  const name = parts.pop();
  return `<span class="library-cell"><i class="library-icon" aria-hidden="true"></i>
    <span><span class="library-name"><strong>${esc(name)}</strong>${pending ? `<span class="review-count" aria-hidden="true" title="${esc(pending)} 条待审批">${esc(pending)}</span>` : ""}</span>${parts.length ? `<small>${esc(parts.join("/"))}</small>` : ""}</span></span>`;
}

export function detailHeading(name, href, label, context = "") {
  $("title").textContent = name;
  $("heading-context").textContent = context;
  const back = $("detail-back");
  back.href = href;
  back.setAttribute("aria-label", label);
  back.title = label;
  back.hidden = false;
}

export function markdown(text, documents, base) {
  const out = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    if (line === "<!-- devcontext:files -->") continue;
    const entry = line.match(/^- \[(.+)\]\((.+)\)$/);
    if (entry && Object.hasOwn(documents, entry[2])) {
      const row = document.createElement("p");
      const anchor = document.createElement("a");
      anchor.href = base + "/" + encodeURIComponent(entry[2]);
      anchor.textContent = entry[1];
      row.append(anchor);
      out.append(row);
      continue;
    }
    const m = line.match(/^(#{1,3}) (.*)$/);
    const el = document.createElement(m ? "h" + (m[1].length + 1) : "p");
    el.textContent = m ? m[2] : line;
    if (line) out.append(el);
  }
  return out;
}
export function projectName(remote) {
  return remote === "@environment" ? "开发环境" : remote;
}
function tree(paths, selected, base, prefix = "") {
  const dirs = new Map(),
    leaves = [];
  for (const path of paths) {
    const rest = path.slice(prefix.length),
      slash = rest.indexOf("/");
    if (slash < 0) {
      leaves.push(path);
      continue;
    }
    const dir = rest.slice(0, slash);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(path);
  }
  return (
    leaves
      .map(
        (path) =>
          `<a class="tree-link" ${path === selected ? 'aria-current="page"' : ""} href="${base}/${encodeURIComponent(path)}">${esc(path.slice(prefix.length))}</a>`,
      )
      .join("") +
    [...dirs]
      .map(
        ([dir, group]) =>
          `<details open><summary>${esc(dir)}</summary>${tree(group, selected, base, prefix + dir + "/")}</details>`,
      )
      .join("")
  );
}
export function libraryReader(paths, path, base, { editable = false, customer = false } = {}) {
  const actions = editable ? button("编辑", "edit") + button("保存", "save", true) : "";
  return `<section class="library-reader">
    <nav class="tree" aria-label="文件目录"><div class="reader-tools"><h2>文件目录</h2>${editable ? '<button class="btn new-file" data-act="newFile" aria-label="新建文件" title="新建文件">＋</button>' : ""}</div>
      ${tree(paths, path, base)}</nav>
    <div class="reader-page"><header><span>${esc(path)}</span><span class="file-tools"><small id="file-state">${editable ? "" : "只读"}</small>${actions}</span></header>
      <article id="${customer ? "preview" : "published-file"}" class="document"></article>
      ${editable ? '<textarea id="draft" aria-label="Markdown 编辑器" hidden></textarea>' : ""}
    </div></section>`;
}
