import { X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn.js";

export interface ToastOptions {
  title: ReactNode;
  description?: ReactNode;
  variant?: "default" | "success" | "destructive";
  /** A button in the toast ("Undo", "Open"); clicking it closes the toast. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds until it closes by itself (paused while hovered or focused). Default 5000; 0 stays until closed. */
  duration?: number;
}
type Toast = ToastOptions & { id: number };
type Show = (options: ToastOptions) => () => void;

const ToastContext = createContext<Show | undefined>(undefined);
const noop: Show = () => () => {};

/**
 * Short messages that close by themselves: "Saved", "Sent to Anna", a new
 * notification. Mount `<ToastProvider>` once near the root; `useToast()`
 * returns `toast(options)` (which returns a close function) anywhere below
 * it, and a harmless no-op without a provider, so a module can call it
 * whether or not the app shows toasts. Announced politely to screen readers.
 * On phones they sit at the top, full-width: the bottom corner is where the
 * app's own thumb bar lives, and a toast there hid the menu it reports on.
 */
export function ToastProvider({ children, closeLabel = "Close" }: { children: ReactNode; closeLabel?: string }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const close = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback<Show>(
    (options) => {
      const id = next.current++;
      // At most five on screen: the oldest go first.
      setToasts((list) => [...list.slice(-4), { ...options, id }]);
      return () => close(id);
    },
    [close],
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      <ol
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 top-[max(0.75rem,env(safe-area-inset-top))] z-[100] flex flex-col gap-2 sm:inset-x-auto sm:top-auto sm:bottom-[max(1rem,env(safe-area-inset-bottom))] sm:right-4 sm:w-[22rem] sm:max-w-[calc(100vw-2rem)]"
      >
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onClose={() => close(t.id)} closeLabel={closeLabel} />
        ))}
      </ol>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast: t, onClose, closeLabel }: { toast: Toast; onClose: () => void; closeLabel: string }) {
  const [paused, setPaused] = useState(false);
  const duration = t.duration ?? 5000;
  useEffect(() => {
    if (!duration || paused) return;
    const timer = setTimeout(onClose, duration);
    return () => clearTimeout(timer);
  }, [duration, paused, onClose]);
  return (
    <li
      className={cn(
        "pointer-events-auto flex items-start gap-3 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-lg",
        t.variant === "success" && "border-success/40",
        t.variant === "destructive" && "border-destructive/50 bg-destructive text-destructive-foreground",
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">{t.title}</p>
        {t.description && <p className={cn("text-xs", t.variant === "destructive" ? "opacity-90" : "text-muted-foreground")}>{t.description}</p>}
      </div>
      {t.action && (
        <button
          type="button"
          className="shrink-0 rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted"
          onClick={() => {
            t.action!.onClick();
            onClose();
          }}
        >
          {t.action.label}
        </button>
      )}
      <button type="button" aria-label={closeLabel} className="shrink-0 rounded-md p-0.5 opacity-70 hover:opacity-100" onClick={onClose}>
        <X className="size-4" />
      </button>
    </li>
  );
}

/** `toast({ title, … })`, or a no-op outside a `ToastProvider`. */
export function useToast(): Show {
  return useContext(ToastContext) ?? noop;
}
