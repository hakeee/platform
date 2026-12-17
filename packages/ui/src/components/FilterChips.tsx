import { cn } from "../lib/cn.js";

/**
 * One-tap filters as chips: "Level: any · beginners · advanced". Picking a
 * chip filters to it; `anyLabel` clears the filter, or is `null` when there
 * is no "any" (a group-by or an order, where one chip is always picked).
 * Shows nothing with fewer than two options, where there's nothing to choose.
 */
export function FilterChips<T extends string | number>({
  label,
  anyLabel = "Any",
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  anyLabel?: string | null;
  value: NoInfer<T> | null;
  options: readonly { value: T; label: string }[];
  onChange(value: NoInfer<T> | null): void;
  className?: string;
}) {
  if (options.length < 2) return null;
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <span className="mr-1 text-sm text-muted-foreground">{label}:</span>
      {[...(anyLabel === null ? [] : [{ value: null, label: anyLabel }]), ...options].map((o) => (
        <button
          key={String(o.value ?? "\u0000any")}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-full border px-3 py-1 text-sm transition-colors",
            value === o.value
              ? "border-primary bg-primary/10 font-medium text-foreground"
              : "border-border bg-transparent text-muted-foreground hover:bg-accent",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
