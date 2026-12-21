import { MODEL_INFO } from "../llama";
import { muted, ProbabilityBar, seconds } from "../ui";
import type { Entry } from "./useAssistant";

type ToolEntry = Extract<Entry, { kind: "tool" }>;

const SPECIALIST: Record<string, string> = { look_at_image: "vision", think_through: "thinker" };

const STATUS_STYLE: Record<string, string> = {
  ok: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  declined: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  pending: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
  error: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
};

export function ToolCard({ entry, pending, onDecide }: { entry: ToolEntry; pending: boolean; onDecide: (approved: boolean) => void }) {
  const specialist = SPECIALIST[entry.call.name];
  const outcome = entry.outcome;
  const [label, style] =
    entry.status === "confirming"
      ? ["needs your OK", STATUS_STYLE.pending]
      : entry.status !== "finished" || !outcome
        ? [entry.status === "running" ? "running" : "called", STATUS_STYLE.pending]
        : outcome.status === "ok"
          ? ["done", STATUS_STYLE.ok]
          : outcome.status === "declined"
            ? ["not approved", STATUS_STYLE.declined]
            : [outcome.status.replace("_", " "), STATUS_STYLE.error];

  return (
    <div className="max-w-[90%] rounded-lg border border-neutral-300 bg-white text-sm dark:border-neutral-700 dark:bg-neutral-950">
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-1.5 dark:border-neutral-800">
        <span className="font-mono font-medium">{entry.call.name}</span>
        {specialist && <span className={`text-xs ${muted}`}>→ {MODEL_INFO[specialist]?.label}</span>}
        <span className={`rounded px-1.5 py-0.5 text-xs ${style}`}>{label}</span>
        {entry.ms !== undefined && <span className={`ml-auto text-xs ${muted}`}>{seconds(entry.ms)}</span>}
      </div>
      <div className="flex flex-col gap-2 px-3 py-2">
        <code className="text-xs break-all">{formatArgs(entry.args ?? entry.call.arguments)}</code>

        {entry.status === "confirming" && pending && (
          <div className="flex flex-wrap items-center gap-2">
            <span>{entry.action}?</span>
            <button className="rounded bg-green-600 px-3 py-1 text-white" onClick={() => onDecide(true)}>
              Allow
            </button>
            <button className="rounded bg-neutral-500 px-3 py-1 text-white" onClick={() => onDecide(false)}>
              Deny
            </button>
          </div>
        )}

        {entry.verdict && (
          <div className="flex flex-col gap-1 rounded bg-neutral-100 p-2 dark:bg-neutral-900">
            <span className="text-xs">
              d1-2B read “{entry.verdict.reply}” as <b>{entry.verdict.choice}</b> in {seconds(entry.verdict.ms)}
            </span>
            {Object.entries(entry.verdict.probabilities).map(([choice, p]) => (
              <ProbabilityBar key={choice} label={choice} value={p} highlight={choice === entry.verdict!.choice} />
            ))}
          </div>
        )}

        {entry.progress && entry.status === "running" && (
          <pre className={`max-h-28 overflow-y-auto text-xs whitespace-pre-wrap ${muted}`}>{entry.progress}</pre>
        )}

        {outcome && (
          <code className={`text-xs break-all ${outcome.status === "ok" ? "" : "text-amber-700 dark:text-amber-400"}`}>
            ← {outcome.status === "ok" ? JSON.stringify(outcome.result) : outcome.error}
          </code>
        )}
      </div>
    </div>
  );
}

function formatArgs(args: unknown): string {
  if (typeof args === "string") return args;
  return JSON.stringify(args);
}

type RouteEntry = Extract<Entry, { kind: "route" }>;

const ROUTE_LABEL: Record<string, string> = {
  fast: "Omni answers directly",
  think: "needs reasoning, so LFM3-1.7B works it out first",
  vision: "about the image, so LFM3-VL-2B looks first",
};

const brainRouteLabel = (brain: string): Record<string, string> => ({
  fast: `${brain} answers without thinking`,
  think: `needs reasoning, so ${brain} thinks first`,
  vision: `about the image: ${brain} answers, asking LFM3-VL-2B to look`,
});

export function RouteCard({ entry }: { entry: RouteEntry }) {
  return (
    <div className="max-w-[90%] rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700">
      <div className="flex items-baseline gap-2">
        <span className="font-medium">d1-2B route</span>
        <span className={muted}>
          {entry.state === "deciding"
            ? "deciding…"
            : entry.state === "failed"
              ? `failed, letting ${entry.brain ?? "Omni"} decide`
              : `${entry.choice}: ${(entry.brain ? brainRouteLabel(entry.brain) : ROUTE_LABEL)[entry.choice ?? ""] ?? ""}`}
        </span>
        {entry.ms !== undefined && <span className={`ml-auto text-xs ${muted}`}>{seconds(entry.ms)}</span>}
      </div>
      {entry.probabilities && (
        <div className="mt-1 flex flex-col gap-0.5">
          {Object.entries(entry.probabilities).map(([choice, p]) => (
            <ProbabilityBar key={choice} label={choice} value={p} highlight={choice === entry.choice} />
          ))}
        </div>
      )}
    </div>
  );
}
