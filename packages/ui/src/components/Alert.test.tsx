import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Alert, AlertDescription, AlertTitle, Problem } from "./Alert.js";

describe("Alert", () => {
  it("renders with an alert role and its content", () => {
    render(
      <Alert>
        <AlertTitle>Heads up</AlertTitle>
        <AlertDescription>Something needs attention.</AlertDescription>
      </Alert>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Heads up")).toBeInTheDocument();
    expect(screen.getByText("Something needs attention.")).toBeInTheDocument();
  });

  it("applies the destructive variant's classes", () => {
    render(<Alert variant="destructive">Failed</Alert>);
    expect(screen.getByRole("alert")).toHaveClass("text-destructive");
  });
});

describe("Problem", () => {
  it("is there only while there's something to say", () => {
    const { rerender } = render(<Problem>{null}</Problem>);
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<Problem>You can't do that.</Problem>);
    expect(screen.getByRole("alert")).toHaveTextContent("You can't do that.");
  });
});
