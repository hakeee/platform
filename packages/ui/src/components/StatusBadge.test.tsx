import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBadge } from "./StatusBadge.js";

describe("StatusBadge", () => {
  it("shows the label with its tone, as a dot by default", () => {
    const { container } = render(<StatusBadge tone="error">failed</StatusBadge>);
    expect(screen.getByText("failed").getAttribute("data-tone")).toBe("error");
    expect(container.querySelector(".bg-destructive")).toBeTruthy();
  });

  it("can be a tinted pill", () => {
    render(
      <StatusBadge tone="ok" variant="pill">
        Sent
      </StatusBadge>,
    );
    expect(screen.getByText("Sent").className).toContain("bg-success/10");
  });
});
