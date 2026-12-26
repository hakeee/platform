/** What pages do around a command: run it, say what went wrong in the module's words, refresh what's shown. */
import { useCallback, useRef, useState } from "react";
import { ModuleRpcError } from "./index.js";

/** What went wrong in words: per HTTP status (a function gets the server's message, and may leave it to `other`), and for anything else. */
export type ProblemTexts = { readonly other: string } & { readonly [status: number]: string | ((message: string) => string | undefined) };

/** The text for an error: `problemOf(error, { 403: t("error.forbidden"), other: t("error.other") })`. */
export function problemOf(error: unknown, texts: ProblemTexts): string {
  const text = error instanceof ModuleRpcError ? texts[error.status] : undefined;
  return (typeof text === "function" ? text((error as ModuleRpcError).message) : text) ?? texts.other;
}

export interface Runner {
  /** Runs an action: what it returned, or undefined when it failed (`problem` then says why). */
  run<R>(action: () => Promise<R>): Promise<R | undefined>;
  /** Runs an action: whether it worked. */
  did(action: () => Promise<unknown>): Promise<boolean>;
  /** Why the last action failed, until the next one starts. */
  problem: string | null;
}

/**
 * Runs a page's commands: clears the last problem, keeps the new one as text, and refreshes afterwards, failed or not (a refusal
 * often means the page was out of date).
 *
 * ```tsx
 * const { run, problem } = useRun((error) => problemText(t, error), () => api.invalidateAll());
 * <Button onClick={() => void run(() => api.commands.remove.call({ id }))} />
 * <Problem>{problem}</Problem>
 * ```
 */
export function useRun(textOf: (error: unknown) => string, refresh?: () => unknown): Runner {
  const [problem, setProblem] = useState<string | null>(null);
  // The newest closures, so `run` itself stays the same between renders.
  const latest = useRef({ textOf, refresh });
  latest.current = { textOf, refresh };
  const run = useCallback(async <R>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      setProblem(latest.current.textOf(error));
      return undefined;
    } finally {
      await latest.current.refresh?.();
    }
  }, []);
  const did = useCallback(async (action: () => Promise<unknown>) => (await run(() => action().then(() => true))) ?? false, [run]);
  return { run, did, problem };
}
