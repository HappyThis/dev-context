import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { ToastProvider } from "@/components/Toast";
import { ThemeProvider } from "@/lib/theme";
import { apiFetch, detectConsoleScope, setUnauthorizedHandler } from "@/lib/api";
import type { SessionAccount } from "@/lib/types";
import { AdminApp } from "./admin/AdminApp";
import { CustomerApp } from "./customer/CustomerApp";
import { LoginPage } from "./LoginPage";

function ConsoleShell() {
  const scope = detectConsoleScope();
  const [account, setAccount] = useState<SessionAccount | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    setUnauthorizedHandler(() => setAccount(null));
    let cancelled = false;
    (async () => {
      try {
        const me = await apiFetch<SessionAccount | null>("/session", "GET", undefined, scope);
        if (!cancelled) setAccount(me);
      } catch {
        if (!cancelled) setAccount(null);
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
      setUnauthorizedHandler(null);
    };
  }, [scope]);

  const refreshAccount = useCallback(async () => {
    try {
      const me = await apiFetch<SessionAccount>("/me", "GET", undefined, scope);
      setAccount(me);
    } catch {
      setAccount(null);
    }
  }, [scope]);

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch("/logout", "POST", undefined, scope);
    } finally {
      setAccount(null);
    }
  }, [scope]);

  if (checking) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--dc-paper)] text-[var(--dc-muted)]">
        <BrandMark size="md" />
        <div className="inline-flex items-center gap-2 text-[13px]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-accent)]" aria-hidden="true" />
          <span>正在加载 DevContext…</span>
        </div>
      </div>
    );
  }

  if (!account) {
    return <LoginPage scope={scope} onSuccess={setAccount} />;
  }

  return scope === "admin" ? (
    <AdminApp account={account} onLogout={handleLogout} />
  ) : (
    <CustomerApp account={account} onLogout={handleLogout} onRefreshAccount={refreshAccount} />
  );
}

export function ConsoleApp() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <ConsoleShell />
      </ToastProvider>
    </ThemeProvider>
  );
}
