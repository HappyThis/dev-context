import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";

type Tone = "info" | "success" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: Tone;
}

interface ToastContextValue {
  notify: (message: string, tone?: Tone) => void;
}

const ToastContext = createContext<ToastContextValue>({ notify: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const notify = useCallback((message: string, tone: Tone = "info") => {
    const id = ++seq;
    setItems((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div
        id="notice"
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-[min(400px,90vw)] flex-col gap-2"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className="dc-animate-in dc-toast pointer-events-auto flex items-center gap-2 rounded-[10px] px-3.5 py-2.5 text-[12.5px] font-medium"
          >
            {item.tone === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--dc-ok)]" aria-hidden="true" />
            ) : item.tone === "error" ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-[var(--dc-danger)]" aria-hidden="true" />
            ) : (
              <Info className="h-4 w-4 shrink-0 text-[var(--dc-accent)]" aria-hidden="true" />
            )}
            <span className="leading-snug">{item.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
