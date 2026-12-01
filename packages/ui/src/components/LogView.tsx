import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { Input } from "./Input.js";

export interface LogLine {
  /** Stable key; the index is used when absent. */
  id?: string | number;
  /** Unix milliseconds or a Date; shown as local hh:mm:ss.mmm. */
  at?: number | Date;
  text: string;
  /** `error` for stderr and failures, `muted` for noise. */
  tone?: "default" | "error" | "muted";
  /** A short tag before the text (a node, a component). */
  source?: string;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function formatTime(at: number | Date) {
  const d = typeof at === "number" ? new Date(at) : at;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * A log tail: monospace lines with optional time, source and tone, a text
 * filter, and follow mode, which keeps it pinned to the newest line until the
 * user scrolls up (scrolling back to the bottom resumes it).
 */
export function LogView({
  lines,
  height = "24rem",
  emptyText = "No lines yet.",
  toolbar = true,
  className,
}: {
  lines: readonly LogLine[];
  height?: string;
  emptyText?: string;
  /** The filter box, follow toggle and line count. */
  toolbar?: boolean;
  className?: string;
}) {
  const [filter, setFilter] = useState("");
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? lines.filter((l) => l.text.toLowerCase().includes(f) || l.source?.toLowerCase().includes(f)) : lines;
  }, [lines, filter]);

  useEffect(() => {
    const el = scroller.current;
    if (follow && el) el.scrollTop = el.scrollHeight;
  }, [shown, follow]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    if (atBottom !== follow) setFollow(atBottom);
  };

  return (
    <div className={cn("flex flex-col overflow-hidden rounded-lg border border-border", className)}>
      {toolbar && (
        <div className="flex items-center gap-3 border-b border-border bg-muted/50 px-2 py-1.5">
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter lines" className="h-8 max-w-xs" />
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
          </label>
          <span className="ml-auto text-xs text-muted-foreground">
            {filter ? `${shown.length} of ${lines.length}` : lines.length} lines
          </span>
        </div>
      )}
      <div ref={scroller} onScroll={onScroll} role="log" className="overflow-auto bg-background p-2 font-mono text-xs leading-5" style={{ height }}>
        {shown.length === 0 ? (
          <p className="text-muted-foreground">{lines.length === 0 ? emptyText : "No lines match the filter."}</p>
        ) : (
          shown.map((l, i) => (
            <div
              key={l.id ?? i}
              data-tone={l.tone ?? "default"}
              className={cn("whitespace-pre-wrap break-all", l.tone === "error" && "text-destructive", l.tone === "muted" && "text-muted-foreground")}
            >
              {l.at !== undefined && <span className="mr-2 select-none text-muted-foreground">{formatTime(l.at)}</span>}
              {l.source && <span className="mr-2 text-info">{l.source}</span>}
              {l.text}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
