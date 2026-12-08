import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { FormFields, type FormFieldSpec, type FormValues } from "./FormFields.js";

const fields: FormFieldSpec[] = [
  { key: "intro", label: "Before you start", kind: "info", help: "It takes two minutes." },
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "dogs", label: "Dogs", kind: "number" },
  { key: "size", label: "Size", kind: "choice", choices: ["small", "big"] },
  { key: "likes", label: "Likes", kind: "multiChoice", choices: ["balls", "food"] },
  { key: "photos", label: "Photos OK?", kind: "yesNo" },
  { key: "agree", label: "I agree to the terms", kind: "yesNo", required: true },
  { key: "sign", label: "Signature", kind: "signature", required: true },
];

function Harness({ onChange }: { onChange: (v: FormValues) => void }) {
  const [values, setValues] = useState<FormValues>({});
  return (
    <FormFields
      fields={fields}
      values={values}
      onChange={(v) => {
        setValues(v);
        onChange(v);
      }}
      errors={{ name: "Fill this in" }}
      labels={{ yes: "Ano", no: "Ne" }}
    />
  );
}

describe("FormFields", () => {
  it("renders each kind and reports values by key", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(screen.getByText("It takes two minutes.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Anna" } });
    fireEvent.change(screen.getByLabelText("Dogs"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Size"), { target: { value: "big" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "food" }));
    fireEvent.click(screen.getByRole("radio", { name: "Ne" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
    fireEvent.change(screen.getByLabelText(/^Signature/), { target: { value: "Anna Malá" } });
    expect(onChange.mock.calls.at(-1)![0]).toEqual({ name: "Anna", dogs: 2, size: "big", likes: ["food"], photos: false, agree: true, sign: "Anna Malá" });
  });

  it("shows errors and the signing hint, tied to their controls", () => {
    render(<Harness onChange={() => {}} />);
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(name.getAttribute("aria-describedby")!)).toHaveTextContent("Fill this in");
    expect(document.getElementById(screen.getByLabelText(/^Signature/).getAttribute("aria-describedby")!)).toHaveTextContent("Type your full name to sign.");
  });
});
