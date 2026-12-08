/**
 * Form fields as data: what a form asks (`FormField[]`) and checking the
 * answers someone gave (`checkAnswers`). The forms module builds forms from
 * them, the portal shows a source's forms to clients with them, and ui's
 * `FormFields` renders them, so a form looks and checks the same everywhere.
 *
 * Answers are by field key: text for text, long text, a date (`YYYY-MM-DD`),
 * a choice and a signature (the signer's typed full name); a number for
 * numbers; true or false for yes/no; a list of values for multiple choice.
 * `info` fields are text to read, with no answer. A required yes/no must be
 * yes: it's how a form asks for consent ("I agree to the terms").
 */
import { z } from "zod";

export const FIELD_KINDS = ["text", "longText", "number", "date", "choice", "multiChoice", "yesNo", "signature", "info"] as const;
export const fieldKind = z.enum(FIELD_KINDS);
export type FieldKind = z.infer<typeof fieldKind>;

export const formField = z.object({
  /** Unique in the form; answers are keyed by it. */
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(300),
  kind: fieldKind,
  required: z.boolean().optional(),
  /** For choice and multiChoice. */
  choices: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  /** A line under the label; for `info`, the text itself. */
  help: z.string().max(5000).optional(),
});
export type FormField = z.infer<typeof formField>;

/** A form's fields: unique keys, choices where they're needed. */
export const formFields = z
  .array(formField)
  .max(100)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((f, i) => {
      if (seen.has(f.key)) ctx.addIssue({ code: "custom", message: `the key "${f.key}" is used twice`, path: [i, "key"] });
      seen.add(f.key);
      if ((f.kind === "choice" || f.kind === "multiChoice") && !f.choices?.length)
        ctx.addIssue({ code: "custom", message: `"${f.label}" needs choices`, path: [i, "choices"] });
    });
  });

export type Answer = string | number | boolean | string[];
export type Answers = Record<string, Answer>;
export const answers = z.record(z.string(), z.union([z.string().max(20_000), z.number(), z.boolean(), z.array(z.string().max(100)).max(50)]));

/** What's wrong with one answer, for the field's key. */
export type AnswerProblem = { key: string; problem: "required" | "invalid" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks `given` against `fields` and returns the answers to keep (only the
 * fields' keys, trimmed, empty ones left out) or the problems. A signature
 * is valid when it's a name of at least two characters.
 */
export function checkAnswers(fields: readonly FormField[], given: Record<string, unknown>): { answers: Answers; problems: AnswerProblem[] } {
  const out: Answers = {};
  const problems: AnswerProblem[] = [];
  for (const f of fields) {
    if (f.kind === "info") continue;
    const raw = given[f.key];
    const value = typeof raw === "string" ? raw.trim() : raw;
    const empty =
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0) ||
      (f.kind === "yesNo" && value === false && f.required);
    if (empty) {
      if (f.required) problems.push({ key: f.key, problem: "required" });
      else if (f.kind === "yesNo" && value === false) out[f.key] = false;
      continue;
    }
    const bad = () => problems.push({ key: f.key, problem: "invalid" });
    switch (f.kind) {
      case "text":
      case "longText":
        if (typeof value !== "string" || value.length > (f.kind === "text" ? 500 : 20_000)) bad();
        else out[f.key] = value;
        break;
      case "signature":
        if (typeof value !== "string" || value.length < 2 || value.length > 200) bad();
        else out[f.key] = value;
        break;
      case "number": {
        const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(",", ".")) : NaN;
        if (!Number.isFinite(n)) bad();
        else out[f.key] = n;
        break;
      }
      case "date":
        if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(value))) bad();
        else out[f.key] = value;
        break;
      case "yesNo":
        if (typeof value !== "boolean") bad();
        else out[f.key] = value;
        break;
      case "choice":
        if (typeof value !== "string" || !f.choices?.includes(value)) bad();
        else out[f.key] = value;
        break;
      case "multiChoice":
        if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && f.choices?.includes(v))) bad();
        else out[f.key] = [...new Set(value as string[])];
        break;
    }
  }
  return { answers: out, problems };
}

/** One answer as text, for lists, exports and the assistant. */
export function answerText(_field: FormField, value: Answer | undefined, yesNo: { yes: string; no: string } = { yes: "yes", no: "no" }): string {
  if (value === undefined) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? yesNo.yes : yesNo.no;
  return String(value);
}
