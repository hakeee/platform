import type { ReactNode } from "react";

export const field = "rounded-md border border-neutral-300 bg-transparent px-2 py-1 disabled:opacity-50 dark:border-neutral-700 dark:[&>option]:bg-neutral-900";

export const primaryButton = "rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900";

export const secondaryButton =
  "rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-50 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800";

export const muted = "text-neutral-500 dark:text-neutral-400";

export function Section({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-medium">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Toggle({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-center gap-2 text-sm ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

export function LevelMeter({ level, threshold }: { level: number; threshold: number }) {
  // Speech RMS is roughly 0.01–0.3; a square-root scale keeps quiet speech visible.
  const scale = (v: number) => Math.min(1, Math.sqrt(v / 0.3));
  return (
    <div className="relative h-2 flex-1 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800" title="Mic level">
      <div
        className={`h-full transition-[width] duration-75 ${level >= threshold ? "bg-green-500" : "bg-neutral-400"}`}
        style={{ width: `${scale(level) * 100}%` }}
      />
      <div className="absolute top-0 h-full w-px bg-red-500" style={{ left: `${scale(threshold) * 100}%` }} />
    </div>
  );
}

/** A horizontal probability bar, 0..1. */
export function ProbabilityBar({ label, value, highlight }: { label: string; value: number; highlight?: boolean }) {
  return (
    <div className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-2 text-sm">
      <span className={`truncate ${highlight ? "font-medium" : muted}`}>{label}</span>
      <div className="h-2 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
        <div className={`h-full ${highlight ? "bg-blue-500" : "bg-neutral-400"}`} style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
      <span className="text-right font-mono text-xs">{(value * 100).toFixed(1)}%</span>
    </div>
  );
}

export function seconds(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function describeError(e: unknown): string {
  if (e instanceof DOMException && e.name === "NotAllowedError") return "Microphone permission was denied.";
  if (e instanceof DOMException && e.name === "NotFoundError") return "No microphone found.";
  return e instanceof Error ? e.message : String(e);
}

/** Model text with **bold** rendered (the models use it for key numbers); everything else stays plain. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*\*[^*]+\*\*)/g)
        .map((part, i) => (part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b> : part))}
    </>
  );
}
