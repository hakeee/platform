import { useLanguage } from "@hakeee/i18n/react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { cn } from "../lib/cn.js";
import { Alert, AlertDescription } from "./Alert.js";
import { Button } from "./Button.js";

const statusOf = (error: unknown): number => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : 0;
};

/**
 * Whether a failed load says nothing about the data: the network failed (no status), the server failed (5xx), or it was
 * busy (408, 429). Refusals (403, 404, 423...) are answers, which the page shows its own way.
 */
export const failedToLoad = (error: unknown): boolean => {
  const status = statusOf(error);
  return status === 0 || status >= 500 || status === 408 || status === 429;
};

/** For QueryClient's `retry`: twice more when the load failed (see `failedToLoad`), never for a refusal. */
export const retryFailedLoads = (failureCount: number, error: unknown): boolean => failureCount < 2 && failedToLoad(error);

const shown = (query: Query) => query.state.status === "error" && query.getObserversCount() > 0 && failedToLoad(query.state.error);

const TEXT = {
  en: { what: "Something didn't load, so what you see may be incomplete.", retry: "Try again" },
  cs: { what: "Něco se nenačetlo, takže to, co vidíte, nemusí být úplné.", retry: "Zkusit znovu" },
};

/**
 * A warning while anything on the screen failed to load, with Try again. Without it a page whose data didn't arrive looks
 * like a page with no data ("No clients yet", "CZK 0"). Mount it once above the pages; it reads TanStack Query's cache,
 * so every module's queries count without each page checking its own errors.
 */
export function LoadProblems({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const failed = useSyncExternalStore(
    (onChange) => cache.subscribe(onChange),
    () => cache.findAll().filter(shown).length,
    () => 0,
  );
  const text = useLanguage() === "cs" ? TEXT.cs : TEXT.en;
  if (!failed) return null;
  return (
    <Alert variant="warning" className={cn("flex flex-wrap items-center gap-3", className)}>
      <AlertDescription className="flex-1">{text.what}</AlertDescription>
      <Button size="sm" variant="secondary" onClick={() => void queryClient.refetchQueries({ predicate: shown })}>
        {text.retry}
      </Button>
    </Alert>
  );
}
