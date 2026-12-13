/**
 * Knobs: a module's defaults that can be set for one person (the view a
 * page opens on, a list's sort). A module declares them with one query in
 * its contract; the attune module reads every source's catalog, proposes a
 * knob when someone keeps choosing the same value, and keeps the values.
 * The module's web part reads a value with module-host's `useKnob`, which
 * falls back to the module's default when nobody provides knobs.
 *
 * ```ts
 * queries: { knobs: knobsQuery }                                  // in the module's contract
 * const knobs = defineKnobs({
 *   view: { label: L("Opens on", "Otevře se na"), default: "board", choices: [
 *     { value: "board", label: L("Board", "Nástěnka") }, { value: "list", label: L("List", "Seznam") } ] },
 * });
 * queries: { knobs: knobs.catalog }                               // in its server
 * const view = useKnob(tasksContract, "view", "board", knobs.values("view"))   // in its web part
 * ```
 */
import { z } from "zod";
import { say, type Label } from "./automation.js";

export const knobInfo = z.object({
  key: z.string(),
  label: z.string(),
  help: z.string().optional(),
  /** The values a person can have, in the order to offer them. */
  choices: z.array(z.object({ value: z.string(), label: z.string() })).min(2),
  /** The value everyone has until set otherwise; one of `choices`. */
  default: z.string(),
});
export type KnobInfo = z.infer<typeof knobInfo>;

/** The `knobs` query: the module's knobs, in a language. */
export const knobsQuery = { input: z.object({ language: z.string().optional() }), output: z.array(knobInfo), vault: false as const };

export interface KnobSpec {
  label: Label;
  help?: Label;
  choices: readonly { value: string; label: Label }[];
  default: string;
}

const KEY = /^[a-z][a-zA-Z0-9]*$/;

/** The `knobs` handler, and the values each knob may hold (for `useKnob`'s check). */
export function defineKnobs<K extends string>(knobs: Readonly<Record<K, KnobSpec>>) {
  for (const [key, k] of Object.entries(knobs) as [string, KnobSpec][]) {
    if (!KEY.test(key)) throw new Error(`knob "${key}": keys are camelCase letters and digits`);
    if (k.choices.length < 2) throw new Error(`knob "${key}" needs at least two choices`);
    if (!k.choices.some((c) => c.value === k.default)) throw new Error(`knob "${key}": the default "${k.default}" isn't one of its choices`);
    if (new Set(k.choices.map((c) => c.value)).size !== k.choices.length) throw new Error(`knob "${key}" offers a value twice`);
  }
  return {
    keys: Object.keys(knobs) as K[],
    values: (key: K): readonly string[] => (knobs[key] as KnobSpec).choices.map((c) => c.value),
    catalog: (_call: unknown, { language = "en" }: { language?: string }): KnobInfo[] =>
      (Object.entries(knobs) as [string, KnobSpec][]).map(([key, k]) => ({
        key,
        label: say(k.label, language),
        ...(k.help ? { help: say(k.help, language) } : {}),
        choices: k.choices.map((c) => ({ value: c.value, label: say(c.label, language) })),
        default: k.default,
      })),
  };
}
