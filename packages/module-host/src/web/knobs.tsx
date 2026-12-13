import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { AnyContract } from "../contract.js";

/**
 * Knobs are a module's defaults that can be set for one person: which view
 * a page opens on, how a list is sorted. The module declares them
 * (`@hakeee/module-kit/knobs`) and reads them here; something else decides
 * the values, usually the attune module, which proposes a knob when
 * someone keeps choosing the same thing. Modules never depend on it.
 */
export interface KnobSource {
  /** The person's value for `<contractId>.<key>`, or undefined for the module's default. */
  value(contractId: string, key: string): string | undefined;
  /** The person chose `value` themselves (a view switched, a sort picked), for learning their habits. */
  chose(contractId: string, key: string, value: string): void;
}

const KnobsContext = createContext<KnobSource | undefined>(undefined);

/** Provides knob values to modules' web parts. Without it, every knob is its default. */
export function KnobsProvider({ source, children }: { source: KnobSource; children: ReactNode }) {
  return <KnobsContext.Provider value={source}>{children}</KnobsContext.Provider>;
}

export interface Knob<V extends string> {
  /** The person's value, or `fallback`. Values the module doesn't offer any more fall back too. */
  readonly value: V;
  /** Tell whoever provides knobs that the person chose `value` here. Doesn't change `value`. */
  chose(value: V): void;
}

/**
 * One of the module's knobs: `const view = useKnob(tasksContract, "view", "board", ["board", "list"])`. Start
 * the page's own state from `view.value` and call `view.chose(v)` when the person switches.
 */
export function useKnob<V extends string>(contract: AnyContract, key: string, fallback: V, values?: readonly V[]): Knob<V> {
  const source = useContext(KnobsContext);
  const raw = source?.value(contract.id, key);
  const value = raw !== undefined && (!values || (values as readonly string[]).includes(raw)) ? (raw as V) : fallback;
  return useMemo(() => ({ value, chose: (v: V) => source?.chose(contract.id, key, v) }), [value, source, contract.id, key]);
}
