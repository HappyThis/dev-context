import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Modal } from "@/components/Modal";

type Product = "client" | "plugin";
interface Release {
  version: string;
  notes: string;
  sizes: Record<string, number>;
  available: boolean;
}
interface Snapshot {
  client: string;
  plugin: string | null;
  plugin_known: boolean;
  restart: boolean;
  platform: string;
  reported: boolean;
  latest: Partial<Record<Product, Release | null>> & { stale: boolean };
}

function sizeLabel(bytes?: number) {
  if (!bytes) return "";
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

export function useUpdates(email?: string | null) {
  const native = window.__TAURI__?.core;
  const [data, setData] = useState<Snapshot>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Product | "check" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const running = useRef(false);
  const check = useCallback(async (product?: Product, version?: string) => {
    if (!native || running.current) return;
    running.current = true;
    setBusy(product || "check");
    setError("");
    try {
      if (product === "client") {
        await native.invoke("install_update", { version });
        return;
      }
      if (product === "plugin") {
        const result = await native.invoke<{ hooks_changed: boolean }>("install_plugin", { version });
        setNotice(`插件 ${version} 已安装。请重启 Codex${result.hooks_changed ? "，并在 /hooks 中检查变更的命令" : ""}。`);
      }
      setData(await native.invoke<Snapshot>("check_update"));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
      running.current = false;
    }
  }, [native]);

  useEffect(() => {
    if (!native) return;
    const initial = window.setTimeout(() => void check(), 500);
    const timer = window.setInterval(() => void check(), 4 * 60 * 60 * 1000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [native, email, check]);

  const products: Product[] = ["client", "plugin"];
  const count = products.filter(p => data?.latest[p]?.available).length;
  const label = count ? `${count} 项可用更新` : data?.restart ? "需重启 Codex" : "检查更新";
  const show = () => { setOpen(true); void check(); };
  const dialog = <Modal open={open} title="版本与更新" busy={busy === "plugin" || busy === "client"}
    onClose={() => setOpen(false)} maxWidthClass="max-w-[490px]"
    footer={<>
      <button disabled={!!busy} onClick={() => void check()} className="mr-auto inline-flex items-center gap-1.5 text-xs text-[var(--dc-muted)] hover:text-[var(--dc-ink)] disabled:opacity-60">
        <RefreshCw className={`h-3.5 w-3.5 ${busy === "check" ? "animate-spin" : ""}`} />
        {busy === "check" ? "检查中…" : "重新检查"}
      </button>
      <button disabled={!!busy} className="dc-win-btn px-3 py-1 text-xs" onClick={() => setOpen(false)}>{count ? "稍后再说" : "完成"}</button>
    </>}>
    <div className="space-y-3 text-[12px]">
      {error && <p role="alert" className="break-words text-red-500">{error}</p>}
      {data?.latest.stale && <p className="text-amber-600">暂时无法同步发布信息，已保留上次可用的版本。</p>}
      {data && !data.reported && email && <p className="text-amber-600">本机版本尚未上报，下次检查时会重试。</p>}
      {(notice || data?.restart) && <p role="status" className="rounded-lg bg-[var(--dc-wash)] p-2.5">{notice || "MCP 工具清单已变化，请重启 Codex 重新加载。"}</p>}
      {!data && !error && <p role="status">正在获取版本信息…</p>}
      {data && products.map(p => {
        const item = data.latest[p];
        const isPlugin = p === "plugin";
        const unknown = isPlugin && !data.plugin_known;
        const size = item && Object.entries(item.sizes).find(([k]) => isPlugin || k.includes(data.platform))?.[1];
        const current = unknown ? "检测失败" : data[p] ? "v" + data[p] : "未安装";
        return <section key={p} className="rounded-[10px] border border-[var(--dc-line)] px-3.5 py-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold">{isPlugin ? "Codex 插件" : "DevContext 客户端"}</h3>
              <p className="mt-1 tabular-nums text-[var(--dc-muted)]">{current}
                {item?.available && <> → v{item.version} {size && " · " + sizeLabel(size)}</>}</p>
            </div>
            {item?.available ? <button disabled={!!busy} onClick={() => void check(p, item.version)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--dc-ink)] px-3 py-1.5 font-medium text-[var(--dc-surface)] disabled:opacity-50">
              <Download className="h-3.5 w-3.5" />{busy === p ? "安装中…" : !data[p] ? "安装插件" : isPlugin ? "立即更新" : "更新并重启"}
            </button> : <span className="text-[var(--dc-muted)]">{unknown ? "请检查 Codex CLI" : !item ? (data.latest.stale ? "暂不可用" : "暂无发布") : "已是最新"}</span>}
          </div>
          {item?.available && item.notes && <p className="mt-2 whitespace-pre-wrap break-words border-t border-[var(--dc-line)] pt-2 leading-relaxed text-[var(--dc-ink-secondary)]">{item.notes}</p>}
        </section>;
      })}
    </div>
  </Modal>;
  return { label, show, dialog, busy: !!busy, remind: count > 0 || data?.restart, version: data ? "v" + data.client : "—" };
}
