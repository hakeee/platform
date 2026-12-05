import type { HTMLAttributes } from "react";
import { cn } from "../lib/cn.js";

export type StatusTone = "ok" | "warn" | "error" | "busy" | "idle";

const dot: Record<StatusTone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  error: "bg-destructive",
  busy: "bg-info animate-pulse",
  idle: "bg-muted-foreground/60",
};

// The tinted look hodypes already hand-rolls on Badge (border-success/40 bg-success/10 text-success).
const pill: Record<StatusTone, string> = {
  ok: "border-success/40 bg-success/10 text-success",
  warn: "border-warning/50 bg-warning/15 text-foreground",
  error: "border-destructive/40 bg-destructive/10 text-destructive",
  busy: "border-info/40 bg-info/10 text-info",
  idle: "border-border bg-muted text-muted-foreground",
};

/**
 * A status in a tone: `<StatusBadge tone="ok">healthy</StatusBadge>`. The
 * default is a coloured dot before the label (dense tables); `variant="pill"`
 * is a tinted rounded badge.
 */
export function StatusBadge({
  tone,
  variant = "dot",
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone: StatusTone; variant?: "dot" | "pill" }) {
  if (variant === "pill")
    return (
      <span
        data-tone={tone}
        className={cn("inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold", pill[tone], className)}
        {...props}
      >
        {children}
      </span>
    );
  return (
    <span data-tone={tone} className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-sm", className)} {...props}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot[tone])} />
      {children}
    </span>
  );
}
