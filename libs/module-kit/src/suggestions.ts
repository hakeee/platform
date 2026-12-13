/**
 * Suggestion sources: a module with a change to propose to one person (a prototype sketched from their
 * ideas, "share this?", "remove what you no longer open") declares one query and two commands, and the
 * attune module shows its proposals with the same limits as its own (one open per surface, a few a week,
 * "not now" waits longer each time, "never" is final). Accepting calls `applySuggestion`; undoing it on
 * attune's learned page calls `revertSuggestion`. A source asks nothing itself and never shows a suggestion.
 *
 * ```ts
 * queries: { suggestions: suggestionsQuery },                                   // in the module's contract
 * commands: { applySuggestion: applySuggestionCommand, revertSuggestion: revertSuggestionCommand },
 * createAttuneServer({ sources: [prototypesContract] })                         // in the app
 * ```
 *
 * A source words its suggestions in the person's language (`language`), since only it knows what they're
 * about. Keys are stable: the same key is the same suggestion, so its "never" sticks to it.
 */
import { z } from "zod";

/** `kind:id`, stable per proposal: `draft:12`, `share:4`. */
export const suggestionKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/)
  .max(100);

export const suggestionDto = z.object({
  key: suggestionKey,
  /** What it proposes, as a question in the person's language: "Sketch a climbing log?" */
  title: z.string().min(1).max(200),
  /** Why, in numbers or plain words: "You've written down 4 ideas about climbing." */
  why: z.string().max(400),
  /** The yes button: "Have a look". Default: the app's "Yes". */
  action: z.string().max(40).optional(),
  /** Where saying yes takes the person (a preview), if anywhere. */
  href: z
    .string()
    .startsWith("/")
    .max(300)
    .refine((h) => !h.startsWith("//"), "a path in the app")
    .optional(),
});
export type SuggestionInfo = z.infer<typeof suggestionDto>;

/** The `suggestions` query: what the source would propose to the caller now, best first. */
export const suggestionsQuery = {
  input: z.object({ language: z.string().optional() }),
  output: z.array(suggestionDto).max(20),
  serverOnly: true as const,
};

/** The `applySuggestion` command: the person said yes. Returns where to go next, if anywhere. */
export const applySuggestionCommand = {
  input: z.object({ key: suggestionKey }),
  output: z.object({ href: suggestionDto.shape.href }),
  serverOnly: true as const,
};

/** The `revertSuggestion` command: the person undid what they said yes to. `reverted: false` when there was nothing left to undo. */
export const revertSuggestionCommand = {
  input: z.object({ key: suggestionKey }),
  output: z.object({ reverted: z.boolean() }),
  serverOnly: true as const,
};
