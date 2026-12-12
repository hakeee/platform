import { useId, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { Checkbox } from "./Checkbox.js";
import { Input } from "./Input.js";
import { Label } from "./Label.js";
import { Textarea } from "./Textarea.js";

/** One field of a form, as data (the same shape as `@hakeee/module-kit/forms`' `FormField`). */
export interface FormFieldSpec {
  key: string;
  label: string;
  kind: "text" | "longText" | "number" | "date" | "choice" | "multiChoice" | "yesNo" | "signature" | "info";
  required?: boolean;
  choices?: readonly string[];
  /** A line under the label; for `info`, the text itself. */
  help?: string;
}
export type FormValue = string | number | boolean | string[];
export type FormValues = Record<string, FormValue>;

export interface FormFieldsLabels {
  /** Next to required fields' labels. Default "required". */
  required: string;
  /** Under a signature field. Default "Type your full name to sign." */
  signHint: string;
  /** The empty option of a choice. Default "Choose…". */
  choose: string;
  yes: string;
  no: string;
}
const DEFAULT_LABELS: FormFieldsLabels = { required: "required", signHint: "Type your full name to sign.", choose: "Choose…", yes: "Yes", no: "No" };

/**
 * A form from data: each field's control by its kind, labelled and with its
 * error, for forms people build themselves (an intake form, a waiver). The
 * caller keeps the values and checks them (module-kit's `checkAnswers` does
 * the same checks as the server). A required yes/no is a checkbox to tick
 * ("I agree"); an optional one asks yes or no.
 */
export function FormFields({
  fields,
  values,
  onChange,
  errors = {},
  disabled = false,
  labels,
  className,
}: {
  fields: readonly FormFieldSpec[];
  values: FormValues;
  onChange(values: FormValues): void;
  /** Error text per field key. */
  errors?: Readonly<Record<string, ReactNode>>;
  disabled?: boolean;
  labels?: Partial<FormFieldsLabels>;
  className?: string;
}) {
  const l = { ...DEFAULT_LABELS, ...labels };
  const set = (key: string, value: FormValue | undefined) => {
    const next = { ...values };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next);
  };
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {fields.map((f) => (
        <FieldControl key={f.key} field={f} value={values[f.key]} set={(v) => set(f.key, v)} error={errors[f.key]} disabled={disabled} labels={l} />
      ))}
    </div>
  );
}

function FieldControl({
  field: f,
  value,
  set,
  error,
  disabled,
  labels: l,
}: {
  field: FormFieldSpec;
  value: FormValue | undefined;
  set(value: FormValue | undefined): void;
  error: ReactNode;
  disabled: boolean;
  labels: FormFieldsLabels;
}) {
  const id = useId();
  const describedBy = error || f.help || f.kind === "signature" ? `${id}-desc` : undefined;
  const common = { id, disabled, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined, "aria-required": f.required || undefined };
  const text = typeof value === "string" ? value : value === undefined ? "" : String(value);

  if (f.kind === "info")
    return (
      <div className="space-y-1 rounded-md bg-muted/50 p-3 text-sm">
        <p className="font-medium">{f.label}</p>
        {f.help && <p className="whitespace-pre-wrap text-muted-foreground">{f.help}</p>}
      </div>
    );

  const label = (
    <Label htmlFor={id} className="flex items-baseline gap-2">
      {f.label}
      {f.required && <span className="text-xs font-normal text-muted-foreground">({l.required})</span>}
    </Label>
  );
  const below = (
    <>
      {(f.help || f.kind === "signature") && !error && (
        <p id={`${id}-desc`} className="text-xs text-muted-foreground">
          {f.help ?? l.signHint}
        </p>
      )}
      {error && (
        <p id={`${id}-desc`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );

  if (f.kind === "yesNo" && f.required)
    return (
      <div className="space-y-1">
        <label className="flex items-start gap-2 text-sm">
          <Checkbox {...common} checked={value === true} onCheckedChange={(v) => set(v === true ? true : undefined)} className="mt-0.5" />
          <span>
            {f.label} <span className="text-xs text-muted-foreground">({l.required})</span>
          </span>
        </label>
        {below}
      </div>
    );

  if (f.kind === "multiChoice" || f.kind === "yesNo") {
    const options = f.kind === "yesNo" ? [l.yes, l.no] : (f.choices ?? []);
    const picked = (o: string, i: number) => (f.kind === "yesNo" ? value === (i === 0) : Array.isArray(value) && value.includes(o));
    return (
      <fieldset className="space-y-1.5" aria-describedby={describedBy} aria-invalid={error ? true : undefined}>
        <legend className="mb-1 flex items-baseline gap-2 text-sm font-medium">
          {f.label}
          {f.required && <span className="text-xs font-normal text-muted-foreground">({l.required})</span>}
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {options.map((o, i) => (
            <label key={o} className="flex items-center gap-2 text-sm">
              {f.kind === "yesNo" ? (
                <input type="radio" name={id} disabled={disabled} checked={picked(o, i)} onChange={() => set(i === 0)} className="accent-primary" />
              ) : (
                <Checkbox
                  disabled={disabled}
                  checked={picked(o, i)}
                  onCheckedChange={(v) => {
                    const list = Array.isArray(value) ? value : [];
                    const next = v === true ? [...list, o] : list.filter((x) => x !== o);
                    set(next.length ? next : undefined);
                  }}
                />
              )}
              {o}
            </label>
          ))}
        </div>
        {below}
      </fieldset>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {label}
      {f.kind === "longText" ? (
        <Textarea {...common} rows={4} value={text} onChange={(e) => set(e.target.value || undefined)} />
      ) : f.kind === "choice" ? (
        <select
          {...common}
          className="h-10 rounded-md border border-input bg-background px-3 text-base sm:text-sm"
          value={text}
          onChange={(e) => set(e.target.value || undefined)}
        >
          <option value="">{l.choose}</option>
          {(f.choices ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...common}
          type={f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}
          inputMode={f.kind === "number" ? "decimal" : undefined}
          autoComplete={f.kind === "signature" ? "name" : undefined}
          className={f.kind === "signature" ? "font-serif text-lg italic" : undefined}
          value={text}
          onChange={(e) =>
            set(
              e.target.value === ""
                ? undefined
                : f.kind === "number"
                  ? Number.isFinite(Number(e.target.value))
                    ? Number(e.target.value)
                    : e.target.value
                  : e.target.value,
            )
          }
        />
      )}
      {below}
    </div>
  );
}
