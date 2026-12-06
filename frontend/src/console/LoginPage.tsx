import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/Button";
import { apiFetch } from "@/lib/api";
import type { ConsoleScope, SessionAccount } from "@/lib/types";

interface LoginPageProps {
  scope: ConsoleScope;
  onSuccess: (account: SessionAccount) => void;
}

export function LoginPage({ scope, onSuccess }: LoginPageProps) {
  const isAdmin = scope === "admin";
  const product = isAdmin ? "平台管理后台" : "客户工作台";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = `${product}登录 · DevContext`;
  }, [product]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await apiFetch("/login", "POST", { email, password }, scope);
      const account = await apiFetch<SessionAccount>("/me", "GET", undefined, scope);
      onSuccess(account);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
      setSubmitting(false);
    }
  }

  return (
    <div className="dc-dot-grid relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-[var(--dc-canvas-outer)] px-4 py-10">
      {/* 柔和顶光氛围 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-36 left-1/2 h-[380px] w-[720px] -translate-x-1/2 rounded-full opacity-55 blur-3xl"
        style={{
          background:
            "radial-gradient(closest-side, rgba(67,83,255,0.18), rgba(147,197,253,0.12) 55%, transparent)",
        }}
      />

      <div className="dc-animate-in relative z-10 w-full max-w-[420px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3.5">
            <BrandMark size="lg" />
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dc-line)] bg-[var(--dc-surface)]/85 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-[var(--dc-muted)] backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--dc-accent)]" aria-hidden="true" />
            <span>DevContext · {isAdmin ? "平台管理" : "知识工作台"}</span>
          </div>
          <h1
            id="login-heading"
            className="mt-3 text-[23px] font-semibold tracking-[-0.03em] text-[var(--dc-ink)]"
          >
            登录{product}
          </h1>
        </div>

        <form
          id="login"
          onSubmit={handleSubmit}
          aria-labelledby="login-heading"
          className="rounded-[18px] border border-[var(--dc-line)] bg-[var(--dc-surface)]/95 p-6 shadow-[0_20px_50px_-24px_rgba(15,23,42,0.18)] backdrop-blur-md sm:p-7"
        >
          <div className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-[12.5px] font-medium text-[var(--dc-ink-secondary)]">
                邮箱
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="username"
                autoFocus
                required
                placeholder="name@company.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError("");
                }}
                className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3.5 text-[14px] text-[var(--dc-ink)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)] focus:shadow-[0_0_0_3px_var(--dc-accent-wash)]"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-[12.5px] font-medium text-[var(--dc-ink-secondary)]">
                密码
              </label>
              <div className="relative mt-1.5">
                <input
                  id="login-password"
                  name="password"
                  type={reveal ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  placeholder="输入账号密码"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError("");
                  }}
                  className="h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] pl-3.5 pr-16 text-[14px] text-[var(--dc-ink)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)] focus:shadow-[0_0_0_3px_var(--dc-accent-wash)]"
                />
                <button
                  type="button"
                  id="password-visibility"
                  aria-label={reveal ? "隐藏密码" : "显示密码"}
                  aria-pressed={reveal}
                  onClick={() => setReveal((v) => !v)}
                  className="absolute right-1.5 top-1/2 inline-flex h-7 -translate-y-1/2 items-center gap-1 rounded-[6px] px-2 text-[12px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                >
                  {reveal ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>{reveal ? "隐藏" : "显示"}</span>
                </button>
              </div>
            </div>
          </div>

          <p
            id="login-error"
            role="alert"
            className={`mt-3 rounded-[8px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] px-3 py-2 text-[12.5px] text-[var(--dc-danger)] ${
              error ? "" : "hidden"
            }`}
          >
            {error}
          </p>

          <Button
            id="login-submit"
            type="submit"
            variant="primary"
            loading={submitting}
            className="mt-5 h-10 w-full rounded-[10px] text-[14px] font-medium"
          >
            <span>{submitting ? "登录中…" : "登录"}</span>
            {!submitting && <ArrowRight className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />}
          </Button>
        </form>
      </div>
    </div>
  );
}
