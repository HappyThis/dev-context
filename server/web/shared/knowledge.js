import { $, esc } from "./ui.js";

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

function documentTarget(href, path) {
  const origin = "https://knowledge.invalid";
  try {
    const url = new URL(href, origin + "/" + path.split("/").map(encodeURIComponent).join("/"));
    return url.origin === origin ? decodeURIComponent(url.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

export function markdown(text, documents, base, path) {
  const out = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    if (line === "<!-- devcontext:files -->") continue;
    const entry = line.match(/^- \[(.+)\]\((.+)\)$/);
    const target = entry ? documentTarget(entry[2], path) : null;
    if (target && Object.hasOwn(documents, target)) {
      const row = document.createElement("p");
      const anchor = document.createElement("a");
      anchor.href = base + "/" + encodeURIComponent(target);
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
export function libraryReader(paths, path, base, { customer = false } = {}) {
  return `<section class="library-reader">
    <nav class="tree" aria-label="文件目录"><div class="reader-tools"><h2>文件目录</h2></div>
      ${tree(paths, path, base)}</nav>
    <div class="reader-page"><header><span>${esc(path)}</span><small>已发布</small></header>
      <article id="${customer ? "preview" : "published-file"}" class="document"></article>
    </div></section>`;
}
