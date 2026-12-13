import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { apiFetch } from "@/lib/api";

type Product = "client" | "plugin";
type Member = Record<Product, string | null> & {
  email: string;
  platform: string | null;
  plugin_known: boolean | null;
  reported_at: string | null;
};
interface Overview {
  latest: Record<Product, { version: string } | null> & { stale: boolean };
  accounts: Member[];
}
const products: Product[] = ["client", "plugin"];
function behind(version: string, latest?: string) {
  if (!latest) return false;
  const v = version.split(".").map(Number);
  const next = latest.split(".").map(Number);
  const i = v.findIndex((n, index) => n !== next[index]);
  return i >= 0 && v[i] < next[i];
}

export function VersionOverview({ org }: { org?: string }) {
  const [report, setReport] = useState<Overview>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let active = true;
    setError("");
    setReport(undefined);
    apiFetch<Overview>(org ? `/orgs/${org}/versions` : "/org/versions", "GET", undefined, org ? "admin" : "customer")
      .then(data => { if (active) setReport(data); })
      .catch(err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [org, refresh]);
  const members = [...(report?.accounts || [])].sort((a, b) => Number(!!b.reported_at) - Number(!!a.reported_at));
  const version = (m: Member, p: Product) => m[p] || (!m.reported_at ? "未上报" : !m.plugin_known ? "检测失败" : "未安装");
  const needsUpdate = (m: Member, p: Product) => !!m[p] && behind(m[p], report?.latest[p]?.version);
  const visible = members.filter(m => !pending || !products.some(p => report?.latest[p]) || products.some(p => needsUpdate(m, p)));
  return <section aria-label="版本统计" className="dc-management space-y-4 text-[13px]">
    <div className="flex items-center justify-between gap-4">
      <p className="text-[var(--dc-muted)]">{report && <><strong className="font-medium text-[var(--dc-ink)]">{members.filter(m => m.reported_at).length}/{members.length} 人已上报</strong><span className="hidden sm:inline"> · 按启用成员最近一次上报统计</span></>}</p>
      <button onClick={() => setRefresh(r => r + 1)} disabled={!report && !error} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"><RefreshCw size={14} /> 刷新</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!report && !error && <p>正在读取版本信息…</p>}
    {report?.latest.stale && <p className="text-amber-600">GitHub 同步失败，最新版本信息可能已过期。</p>}
    {report && <>
      <div className="grid gap-3 sm:grid-cols-2">
        {products.map(p => {
          const latest = report.latest[p]?.version;
          const counts = new Map<string, number>();
          members.forEach(m => counts.set(version(m,p), (counts.get(version(m,p)) || 0) + 1));
          return <div key={p} className="rounded-xl border border-[var(--dc-line)] bg-[var(--dc-surface)] p-4">
            <div className="flex justify-between gap-2 font-semibold"><span>{p === "client" ? "客户端" : "Codex 插件"}</span>
              <span className="text-xs font-medium text-[var(--dc-muted)]">{latest ? "最新 v" + latest : report.latest.stale ? "暂不可用" : "暂无正式发布"}</span></div>
            {latest && <p className="mt-2">最新版本 {members.filter(m => m[p] === latest).length} 人 · 待更新 {members.filter(m => needsUpdate(m,p)).length} 人</p>}
            <div className="mt-3 flex flex-wrap gap-1.5">{Array.from(counts).map(([v,n]) =>
              <span key={v} className="rounded-md bg-[var(--dc-wash)] px-2 py-1 text-xs tabular-nums">{v} · {n} 人</span>)}</div>
          </div>;
        })}
      </div>
      {products.some(p => report.latest[p]) && <label className="inline-flex items-center gap-2"><input type="checkbox" checked={pending} onChange={e => setPending(e.target.checked)} />只看待更新</label>}
      <div className="max-h-[360px] overflow-auto rounded-xl border border-[var(--dc-line)]">
        <table className="dc-responsive-table dc-versions w-full whitespace-nowrap text-left text-xs">
          <thead className="sticky top-0 bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)]"><tr>
            {["成员", "平台", "客户端", "Codex 插件", "上报时间"].map(t => <th key={t} className="px-4 py-2.5 font-medium">{t}</th>)}
          </tr></thead>
          <tbody>{visible.map(m => <tr key={m.email} className="border-t border-[var(--dc-line-subtle)]">
            <td className="px-4 py-3">{m.email}</td><td className="px-4" data-label="平台">{m.platform?.replace("windows-x86_64","Windows x64").replace("darwin-aarch64","macOS ARM").replace("darwin-x86_64","macOS Intel") || "—"}</td>
            {products.map(p => <td key={p} className="px-4 tabular-nums" data-label={p === "client" ? "客户端" : "插件"}>{version(m,p)}
              {needsUpdate(m,p) && <span className="ml-2 text-amber-600">待更新</span>}</td>)}
            <td className="px-4" data-label="上报时间">{m.reported_at ? new Date(m.reported_at).toLocaleString() : "—"}</td>
          </tr>)}</tbody>
        </table>
        {!visible.length && <p className="p-5 text-center text-[var(--dc-muted)]">暂无匹配成员</p>}
      </div>
    </>}
  </section>;
}
