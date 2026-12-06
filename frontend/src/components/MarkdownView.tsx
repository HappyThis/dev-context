import { useEffect, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

interface MarkdownViewProps {
  text: string;
  documents?: Record<string, string>;
  baseHash?: string;
  currentPath?: string;
  className?: string;
}

function resolveDocTarget(href: string, currentPath: string): string | null {
  if (!href || /^(?:https?:|mailto:|#)/i.test(href)) return null;
  const origin = "https://knowledge.invalid";
  try {
    const encoded = currentPath.split("/").map(encodeURIComponent).join("/");
    const url = new URL(href, `${origin}/${encoded}`);
    return url.origin === origin ? decodeURIComponent(url.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

function normalizeCjkBold(source: string): string {
  const segments = source.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(/\*\*([^*\n]+?[？。！；：、）])\s+\*\*/g, "**$1**");
    })
    .join("");
}

function escapeHtml(raw: string): string {
  return raw.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

export function MarkdownView({
  text,
  documents,
  baseHash,
  currentPath = "index.md",
  className = "",
}: MarkdownViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => {
    const cleaned = normalizeCjkBold(text.replace(/^<!--\s*devcontext:files\s*-->$/gm, ""));
    const renderer = new marked.Renderer();

    renderer.link = ({ href, title, tokens }) => {
      const label = renderer.parser.parseInline(tokens);
      const rawHref = href || "";
      const target = documents && baseHash ? resolveDocTarget(rawHref, currentPath) : null;
      if (target && documents && Object.hasOwn(documents, target)) {
        const dest = `${baseHash}/${encodeURIComponent(target)}`;
        return `<a href="${dest}">${label}</a>`;
      }
      if (/^https?:\/\//i.test(rawHref)) {
        const titleAttr = title ? ` title="${title.replace(/"/g, "&quot;")}"` : "";
        return `<a href="${rawHref}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
      }
      return `<span>${label}</span>`;
    };

    renderer.code = ({ text: codeText, lang }) => {
      const label = (lang || "code").trim();
      return `<div class="dc-code-block"><div class="dc-code-head"><span>${escapeHtml(label)}</span><button type="button" class="dc-code-copy" data-copy-code="1">复制</button></div><pre><code>${escapeHtml(codeText)}</code></pre></div>`;
    };

    const raw = marked.parse(cleaned, {
      gfm: true,
      breaks: false,
      renderer,
    }) as string;

    return DOMPurify.sanitize(raw, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ["target", "rel", "data-copy-code"],
    });
  }, [text, documents, baseHash, currentPath]);

  // 委托绑定代码块一键复制
  useEffect(() => {
    const container = rootRef.current;
    if (!container) return;
    const onClick = async (event: MouseEvent) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-copy-code]");
      if (!btn) return;
      const code = btn.closest(".dc-code-block")?.querySelector("pre code")?.textContent ?? "";
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = "已复制";
        window.setTimeout(() => {
          btn.textContent = "复制";
        }, 1800);
      } catch {
        btn.textContent = "复制失败";
      }
    };
    container.addEventListener("click", onClick);
    return () => container.removeEventListener("click", onClick);
  }, [html]);

  return (
    <div
      ref={rootRef}
      className={`dc-prose ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
