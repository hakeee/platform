import { cn } from "../lib/cn.js";

export interface WizardStep {
  readonly id: string;
  readonly label: string;
}

/**
 * Progress through a multi-step flow (capture → log → confirm): completed steps stay tappable to go
 * back, the current step is filled, upcoming steps are disabled until reached. Saving in the middle
 * of each step is the flow's job; this is only the wayfinding on top of it.
 */
export function WizardSteps({
  steps,
  current,
  onStep,
  ariaLabel,
  className,
}: {
  steps: readonly WizardStep[];
  /** The current step's id. */
  current: string;
  /** Going back to a completed step. Omit to render a read-only progress indicator. */
  onStep?: (id: string) => void;
  ariaLabel?: string;
  className?: string;
}) {
  const currentIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === current),
  );
  return (
    <ol aria-label={ariaLabel} className={cn("flex gap-1.5", className)}>
      {steps.map((step, i) => {
        const state = i < currentIndex ? "done" : i === currentIndex ? "current" : "upcoming";
        return (
          <li key={step.id} className="flex-1">
            <button
              type="button"
              disabled={state === "upcoming" || !onStep}
              aria-current={state === "current" ? "step" : undefined}
              onClick={() => onStep?.(step.id)}
              className={cn(
                "w-full rounded-full px-2 py-1.5 text-center text-xs font-medium",
                state === "current" && "bg-primary text-primary-foreground",
                state === "done" && "bg-primary/15 text-primary",
                state === "upcoming" && "bg-muted text-muted-foreground",
                state === "upcoming" && "opacity-60",
              )}
            >
              {state === "done" ? "✓ " : ""}
              {step.label}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
