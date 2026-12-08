import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FormFieldSpec } from "./FormFields.js";
import { fieldsComplete, FormFieldsEditor } from "./FormFieldsEditor.js";

function Harness({ onChange, initial = [] }: { onChange: (f: FormFieldSpec[]) => void; initial?: FormFieldSpec[] }) {
  const [fields, setFields] = useState<FormFieldSpec[]>(initial);
  return (
    <FormFieldsEditor
      fields={fields}
      kinds={["text", "choice", "date"]}
      onChange={(f) => {
        setFields(f);
        onChange(f);
      }}
    />
  );
}

describe("FormFieldsEditor", () => {
  it("adds fields of the offered kinds with stable keys, edits, moves and removes them", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Short text", "One choice", "Date"]);
    fireEvent.click(screen.getByText("Add a field"));
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Level" } });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "choice" } });
    fireEvent.click(screen.getByText("Add a field"));
    fireEvent.change(screen.getAllByLabelText("Question")[1]!, { target: { value: "Size" } });
    expect(fieldsComplete(onChange.mock.calls.at(-1)![0])).toBe(false);
    fireEvent.change(screen.getByLabelText("Choices (one per line)"), { target: { value: "S\nM" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Move up" })[1]!);
    fireEvent.click(screen.getAllByRole("checkbox")[0]!);
    const fields = onChange.mock.calls.at(-1)![0] as FormFieldSpec[];
    expect(fields).toEqual([
      { key: "q2", label: "Size", kind: "choice", choices: ["S", "M"], required: true },
      { key: "q1", label: "Level", kind: "text" },
    ]);
    expect(fieldsComplete(fields)).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove the field" })[0]!);
    fireEvent.click(screen.getByText("Add a field"));
    expect((onChange.mock.calls.at(-1)![0] as FormFieldSpec[]).map((f) => f.key)).toEqual(["q1", "q2"]);
  });
});
