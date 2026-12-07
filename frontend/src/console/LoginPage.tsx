import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff, Moon, Sun } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/Button";
import { apiFetch } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import type { ConsoleScope, SessionAccount } from "@/lib/types";

interface LoginPageProps {
  scope: ConsoleScope;
  onSuccess: (account: SessionAccount) => void;
}

export function LoginPage({ scope, onSuccess }: LoginPageProps) {
  const isAdmin = scope === "admin";
  const product = isAdmin ? "平台管理后台" : "客户工作台";
  const { theme, toggleTheme } = useTheme();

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
    <div
      className="relative flex min-h-dvh flex-col items-center justify-center bg-[var(--dc-paper)] px-4 py-12"
      style={{
        backgroundImage:
          theme === "dark"
            ? "radial-gradient(ellipse 68% 42% at 50% 0%, rgba(129,140,248,0.065), transparent 72%)"
            : "radial-gradient(ellipse 68% 42% at 50% 0%, rgba(15,23,42,0.036), transparent 72%)",
      }}
    >
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
        title={theme === "dark" ? "切换浅色" : "切换深色"}
        className="fixed right-4 top-4 inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
      >
        {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
      </button>
      <div className="dc-animate-in w-full max-w-[356px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <BrandMark size="md" className="h-[38px] w-[38px] rounded-[10.5px]" />
          <h1
            id="login-heading"
            className="mt-4 text-[19px] font-semibold tracking-[-0.025em] text-[var(--dc-ink)]"
          >
            登录{product}
          </h1>
          <p className="mt-1 text-[12.5px] tracking-[0.01em] text-[var(--dc-muted)]">DevContext</p>
        </div>

        <form
          id="login"
          onSubmit={handleSubmit}
          aria-labelledby="login-heading"
          className="dc-elevated-card p-6"
        >
          <div className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-[12.5px] font-medium text-[var(--dc-ink-secondary)]"
              >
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
                className="mt-1.5 h-[38px] w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-3 text-[13.5px] text-[var(--dc-ink)] shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] transition-all placeholder:text-[var(--dc-faint)] hover:border-[var(--dc-line-strong)] focus:border-[var(--dc-primary)] focus:shadow-[0_0_0_3px_rgba(18,23,38,0.08)]"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-[12.5px] font-medium text-[var(--dc-ink-secondary)]"
              >
                密码
              </label>
              <div className="relative mt-1.5">
                <input
                  id="login-password"
                  name="password"
                  type={reveal ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  placeholder="请输入密码"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError("");
                  }}
                  className="h-[38px] w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)] pl-3 pr-10 text-[13.5px] text-[var(--dc-ink)] shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] transition-all placeholder:text-[var(--dc-faint)] hover:border-[var(--dc-line-strong)] focus:border-[var(--dc-primary)] focus:shadow-[0_0_0_3px_rgba(18,23,38,0.08)]"
                />
                <button
                  type="button"
                  id="password-visibility"
                  aria-label={reveal ? "隐藏密码" : "显示密码"}
                  aria-pressed={reveal}
                  onClick={() => setReveal((v) => !v)}
                  className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-[6px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                >
                  {reveal ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <p
            id="login-error"
            role="alert"
            className={`mt-3.5 rounded-[8px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] px-3 py-2 text-[12.5px] text-[var(--dc-danger)] ${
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
            className="mt-5 h-[38px] w-full rounded-[8px] text-[13.5px] font-medium"
          >
            {submitting ? "登录中…" : "登录"}
          </Button>
        </form>
      </div>
    </div>
  );
}
