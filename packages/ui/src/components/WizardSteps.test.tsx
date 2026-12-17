import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WizardSteps } from "./WizardSteps.js";

const steps = [
  { id: "capture", label: "1 · Capture" },
  { id: "log", label: "2 · Log" },
  { id: "note", label: "3 · Draft & send" },
];

describe("WizardSteps", () => {
  it("marks the current step, checks completed ones, and disables upcoming ones", () => {
    const onStep = vi.fn();
    render(<WizardSteps steps={steps} current="log" onStep={onStep} ariaLabel="Steps" />);
    expect(screen.getByRole("button", { name: "✓ 1 · Capture" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "2 · Log" })).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "3 · Draft & send" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "✓ 1 · Capture" }));
    expect(onStep).toHaveBeenCalledWith("capture");
  });

  it("is read-only without onStep", () => {
    render(<WizardSteps steps={steps} current="capture" />);
    expect(screen.getByRole("button", { name: "1 · Capture" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "1 · Capture" })).toHaveAttribute("aria-current", "step");
  });
});
