import { Check } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "../lib/cn.js";

/** The swatch colours (swatches.css): a fixed set to tell people or things apart. */
export const SWATCHES = ["sage", "teal", "sky", "indigo", "plum", "rose", "coral", "amber", "olive", "slate", "ocean", "violet", "berry", "brown"] as const;
export type SwatchColor = (typeof SWATCHES)[number];

/** The CSS colour of a swatch (`var(--swatch-teal)`), e.g. for WeekGrid's `color`. Text on it: `SWATCH_FOREGROUND`. */
export const swatchVar = (color: SwatchColor) => `var(--swatch-${color})`;
export const SWATCH_FOREGROUND = "var(--swatch-foreground)";

/**
 * A stable swatch for an id when nobody picked one: the same id always gets
 * the same colour, and neighbouring ids get different ones.
 */
export const autoSwatch = (id: number): SwatchColor => SWATCHES[((id % SWATCHES.length) + SWATCHES.length) % SWATCHES.length]!;

/** A small dot in a swatch colour, for legends and lists. */
export function Swatch({ color, className, style }: { color: SwatchColor; className?: string; style?: CSSProperties }) {
  return <span aria-hidden className={cn("inline-block size-3 shrink-0 rounded-full", className)} style={{ background: swatchVar(color), ...style }} />;
}

/**
 * A grid of swatches to pick one. `taken` names who else has a colour: those
 * are faded and say so, but can still be picked.
 */
export function SwatchPicker({
  value,
  onChange,
  taken = {},
  disabled = false,
  className,
  "aria-label": ariaLabel = "Colour",
}: {
  value: SwatchColor | null;
  onChange(color: SwatchColor): void;
  taken?: Partial<Record<SwatchColor, readonly string[]>>;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("grid grid-cols-7 gap-2", className)}>
      {SWATCHES.map((color) => {
        const others = taken[color] ?? [];
        const label = others.length ? `${color} (also ${others.join(", ")})` : color;
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={value === color}
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={() => onChange(color)}
            className={cn(
              "flex aspect-square items-center justify-center rounded-lg ring-offset-2 ring-offset-background transition hover:brightness-110 disabled:opacity-50",
              value === color && "ring-2 ring-ring",
              others.length > 0 && value !== color && "opacity-50",
            )}
            style={{ background: swatchVar(color), color: SWATCH_FOREGROUND }}
          >
            {value === color && <Check className="size-4" />}
          </button>
        );
      })}
    </div>
  );
}

/** Who's which colour: a row of dots and names. Items with `onClick` are buttons (e.g. to change the colour). */
export function SwatchLegend({
  items,
  className,
}: {
  items: readonly { key: string | number; label: string; color: SwatchColor; onClick?: () => void }[];
  className?: string;
}) {
  if (!items.length) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground", className)}>
      {items.map((item) =>
        item.onClick ? (
          <button
            key={item.key}
            type="button"
            onClick={item.onClick}
            className="inline-flex items-center gap-1.5 rounded-md bg-transparent px-1 py-0.5 hover:bg-accent hover:text-foreground"
          >
            <Swatch color={item.color} />
            {item.label}
          </button>
        ) : (
          <span key={item.key} className="inline-flex items-center gap-1.5 px-1 py-0.5">
            <Swatch color={item.color} />
            {item.label}
          </span>
        ),
      )}
    </div>
  );
}

/**
 * One background for several colours: the colour itself, or diagonal stripes
 * of each (a session two people teach). Null for none. Works anywhere a CSS
 * background does: WeekGrid's `color`, Timeline bars, legends.
 */
export function stripes(colors: readonly string[]): string | null {
  if (colors.length <= 1) return colors[0] ?? null;
  const step = 100 / colors.length;
  return `repeating-linear-gradient(135deg, ${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
}
