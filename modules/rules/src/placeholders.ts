/**
 * What `{placeholders}` an action's params may use: the trigger's fields
 * (and what's inside them, `{task.title}`), the ids that make an
 * occurrence unique, `{orgId}`, `{at}`, `{date}` for schedules and date
 * triggers, and earlier actions' results (`{last.x}` for the one just
 * before, `{steps.<n>.x}` for any before). Shared by the editor (warnings,
 * the `{` menu) and the server (refusing a rule that uses a value that
 * won't be there).
 */
import type { Catalog, RuleAction } from "./contract.js";

/** The `{path}` placeholders in a param value (strings, lists of strings). */
export function placeholdersIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(placeholdersIn);
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\{([\w.]+)\}/g)].map((m) => m[1]!);
}

/** The paths action `index` may use, or null when the trigger doesn't say what it carries (an app event without fields). */
export function availablePaths(catalog: Catalog, trigger: string, actions: readonly Pick<RuleAction, "type">[], index: number): string[] | null {
  const t = catalog.triggers.find((x) => x.key === trigger);
  if (!t || (t.source === "app" && t.kind === "event" && t.fields.length === 0)) return null;
  const paths = new Set(["orgId", "at", ...t.fields.map((f) => f.path), ...t.idFrom.filter((p) => p !== "_")]);
  if (t.kind !== "event") paths.add("date");
  actions.slice(0, index).forEach((a, j) => {
    for (const r of catalog.actions.find((x) => x.key === a.type)?.returns ?? []) {
      paths.add(`steps.${j}.${r.path}`);
      if (j === index - 1) paths.add(`last.${r.path}`);
    }
  });
  return [...paths];
}

export const isAvailable = (path: string, available: readonly string[]) => available.some((a) => path === a || path.startsWith(`${a}.`));

/** Placeholders in the rule's actions that won't be there when it runs. */
export function unknownPlaceholders(catalog: Catalog, trigger: string, actions: readonly RuleAction[]): { action: number; placeholder: string }[] {
  return actions.flatMap((a, i) => {
    const available = availablePaths(catalog, trigger, actions, i);
    if (!available) return [];
    return [...new Set(Object.values(a.params).flatMap(placeholdersIn))]
      .filter((p) => !isAvailable(p, available))
      .map((placeholder) => ({ action: i, placeholder }));
  });
}
