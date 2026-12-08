import { useState } from "react";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";
import { Checkbox } from "./Checkbox.js";
import { Field } from "./Field.js";
import type { FormFieldSpec } from "./FormFields.js";
import { Input } from "./Input.js";
import { Textarea } from "./Textarea.js";

type Kind = FormFieldSpec["kind"];
export const FIELD_KIND_ORDER: readonly Kind[] = ["text", "longText", "number", "date", "choice", "multiChoice", "yesNo", "signature", "info"];

export interface FormFieldsEditorLabels {
  kinds: Record<Kind, string>;
  label: string;
  choices: string;
  help: string;
  helpInfo: string;
  required: string;
  kind: string;
  add: string;
  up: string;
  down: string;
  remove: string;
  empty: string;
}
const DEFAULT_LABELS: FormFieldsEditorLabels = {
  kinds: {
    text: "Short text",
    longText: "Long text",
    number: "Number",
    date: "Date",
    choice: "One choice",
    multiChoice: "Several choices",
    yesNo: "Yes / no (required: must be ticked)",
    signature: "Signature (typed name)",
    info: "Text to read",
  },
  label: "Question",
  choices: "Choices (one per line)",
  help: "Help text",
  helpInfo: "Text to read",
  required: "Required",
  kind: "Kind",
  add: "Add a field",
  up: "Move up",
  down: "Move down",
  remove: "Remove the field",
  empty: "No fields yet: add the first one below.",
};

/** Whether every field can be saved: a label, and choices where they're needed. */
export const fieldsComplete = (fields: readonly FormFieldSpec[]) =>
  fields.every((f) => f.label.trim() && (!(f.kind === "choice" || f.kind === "multiChoice") || (f.choices?.length ?? 0) > 0));

/**
 * Building a form's fields (the data `FormFields` renders): add a field of a
 * kind, set its question, choices, help text and whether it's required, move
 * and remove. New fields get keys `q1`, `q2`, … that never change, so answers
 * stay matched when labels do. Offer fewer kinds with `kinds`.
 */
export function FormFieldsEditor({
  fields,
  onChange,
  kinds = FIELD_KIND_ORDER,
  labels,
  keyPrefix = "q",
}: {
  fields: readonly FormFieldSpec[];
  onChange(fields: FormFieldSpec[]): void;
  kinds?: readonly Kind[];
  /** Kinds not offered need no name. */
  labels?: Partial<Omit<FormFieldsEditorLabels, "kinds">> & { kinds?: Partial<FormFieldsEditorLabels["kinds"]> };
  /** New keys are this plus a number. Default `q`. */
  keyPrefix?: string;
}) {
  const l = { ...DEFAULT_LABELS, ...labels, kinds: { ...DEFAULT_LABELS.kinds, ...labels?.kinds } };
  const [kind, setKind] = useState<Kind>(kinds[0] ?? "text");
  const nextKey = () => {
    for (let n = fields.length + 1; ; n++) if (!fields.some((f) => f.key === `${keyPrefix}${n}`)) return `${keyPrefix}${n}`;
  };
  const change = (i: number, patch: Partial<FormFieldSpec>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => {
    const next = [...fields];
    const [f] = next.splice(i, 1);
    next.splice(i + by, 0, f!);
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {!fields.length && <p className="text-sm text-muted-foreground">{l.empty}</p>}
      <ol className="space-y-3">
        {fields.map((f, i) => (
          <li key={f.key} className="space-y-2 rounded-lg border p-3" aria-label={f.label || l.kinds[f.kind]}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{l.kinds[f.kind]}</Badge>
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={l.up} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={l.down} disabled={i === fields.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={l.remove} onClick={() => onChange(fields.filter((_, j) => j !== i))}>
                  ×
                </Button>
              </span>
            </div>
            <Field label={l.label}>
              <Input value={f.label} onChange={(e) => change(i, { label: e.target.value })} maxLength={300} />
            </Field>
            {(f.kind === "choice" || f.kind === "multiChoice") && (
              <Field label={l.choices}>
                <Textarea
                  rows={3}
                  value={(f.choices ?? []).join("\n")}
                  onChange={(e) => {
                    const choices = e.target.value.split("\n").map((c) => c.trim());
                    // Keep a trailing empty line while typing the next choice.
                    change(i, { choices: e.target.value.endsWith("\n") ? choices : choices.filter(Boolean) });
                  }}
                />
              </Field>
            )}
            <Field label={f.kind === "info" ? l.helpInfo : l.help}>
              <Textarea
                rows={f.kind === "info" ? 3 : 1}
                value={f.help ?? ""}
                onChange={(e) => change(i, { help: e.target.value || undefined })}
                maxLength={5000}
              />
            </Field>
            {f.kind !== "info" && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={!!f.required} onCheckedChange={(v) => change(i, { required: v === true || undefined })} />
                {l.required}
              </label>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={l.kind}>
          <select className="h-10 rounded-md border border-input bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {l.kinds[k]}
              </option>
            ))}
          </select>
        </Field>
        <Button
          variant="secondary"
          onClick={() =>
            onChange([
              ...fields,
              {
                key: nextKey(),
                label: "",
                kind,
                ...(kind === "choice" || kind === "multiChoice" ? { choices: [] } : {}),
                ...(kind === "signature" ? { required: true } : {}),
              },
            ])
          }
        >
          {l.add}
        </Button>
      </div>
    </div>
  );
}
