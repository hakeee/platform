import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LogView } from "./LogView.js";

describe("LogView", () => {
  const lines = [
    { id: 1, at: new Date(2026, 0, 1, 9, 5, 7, 42), text: "listening on 5000" },
    { id: 2, text: "connection refused", tone: "error" as const, source: "web" },
  ];

  it("shows lines with time, source and tone", () => {
    render(<LogView lines={lines} />);
    expect(screen.getByText("09:05:07.042")).toBeTruthy();
    expect(screen.getByText("web")).toBeTruthy();
    expect(screen.getByText("connection refused").closest("[data-tone]")?.getAttribute("data-tone")).toBe("error");
    expect(screen.getByText("2 lines")).toBeTruthy();
  });

  it("filters by text or source", () => {
    render(<LogView lines={lines} />);
    fireEvent.change(screen.getByLabelText("Filter lines"), { target: { value: "LISTEN" } });
    expect(screen.queryByText("connection refused")).toBeNull();
    expect(screen.getByText("1 of 2 lines")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter lines"), { target: { value: "nothing" } });
    expect(screen.getByText("No lines match the filter.")).toBeTruthy();
  });

  it("says when there's nothing yet", () => {
    render(<LogView lines={[]} emptyText="Waiting for output" toolbar={false} />);
    expect(screen.getByText("Waiting for output")).toBeTruthy();
    expect(screen.queryByLabelText("Filter lines")).toBeNull();
  });

  it("stops following when scrolled up", () => {
    render(<LogView lines={lines} />);
    const follow = screen.getByLabelText("Follow") as HTMLInputElement;
    expect(follow.checked).toBe(true);
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 100, configurable: true });
    log.scrollTop = 200;
    fireEvent.scroll(log);
    expect(follow.checked).toBe(false);
  });
});
