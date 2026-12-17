import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { niceCeil, TimeSeriesChart, type TimeBucket } from "./TimeSeriesChart.js";
import { Sparkline } from "./Sparkline.js";

const series = [
  { key: "ok", label: "Spans", color: "var(--chart-1)" },
  { key: "error", label: "Errors", color: "var(--chart-critical)" },
];
const start = Date.UTC(2026, 11, 17, 13, 0);
const buckets: TimeBucket[] = [
  { start, values: { ok: 12, error: 0 } },
  { start: start + 60_000, values: { ok: 30, error: 4 } },
  { start: start + 120_000, values: { ok: 0, error: 0 } },
];

describe("TimeSeriesChart", () => {
  it("stacks the series in columns under a clean top, with a legend and a table", () => {
    const { container } = render(<TimeSeriesChart series={series} buckets={buckets} stepMs={60_000} aria-label="Spans per minute" />);
    expect(screen.getByRole("img", { name: "Spans per minute" })).toBeTruthy();
    expect(screen.getAllByText("Errors").length).toBeGreaterThan(0);
    // 34 rounds up to 50: ticks 0, 25, 50.
    expect(["0", "25", "50"].every((t) => screen.getAllByText(t).length > 0)).toBe(true);
    const columns = container.querySelectorAll("[data-bucket]");
    expect(columns).toHaveLength(3);
    expect(columns[1]!.querySelectorAll("[style*=background]")).toHaveLength(2);
    expect(columns[2]!.querySelectorAll("[style*=background]")).toHaveLength(0);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("shows a column's values on hover and on the keyboard, and reports a pick", () => {
    const onSelect = vi.fn();
    const { container } = render(<TimeSeriesChart series={series} buckets={buckets} stepMs={60_000} onSelect={onSelect} />);
    fireEvent.mouseEnter(container.querySelector('[data-bucket="1"]')!);
    expect(screen.getByRole("tooltip").textContent).toContain("30Spans");
    expect(screen.getByRole("tooltip").textContent).toContain("4Errors");
    const plot = screen.getByRole("img");
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByRole("tooltip").textContent).toContain("0Spans");
    fireEvent.keyDown(plot, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(buckets[2]);
    fireEvent.click(container.querySelector('[data-bucket="0"]')!);
    expect(onSelect).toHaveBeenLastCalledWith(buckets[0]);
  });

  it("picks clean tops", () => {
    expect([0, 1, 3, 7, 34, 120, 2400].map(niceCeil)).toEqual([1, 1, 5, 10, 50, 200, 2500]);
  });
});

describe("Sparkline", () => {
  it("draws the trend with a dot on the latest value and names each point", () => {
    const { container } = render(<Sparkline values={[1, 4, 2, 8]} label="Requests" titleOf={(v, i) => `${v} at ${i}`} />);
    expect(screen.getByRole("img", { name: "Requests" })).toBeTruthy();
    expect(container.querySelector("polyline")!.getAttribute("points")!.split(" ")).toHaveLength(4);
    expect(container.querySelector("circle")!.getAttribute("cy")).toBe("3");
    expect([...container.querySelectorAll("title")].map((t) => t.textContent)).toEqual(["1 at 0", "4 at 1", "2 at 2", "8 at 3"]);
  });

  it("lies flat without traffic", () => {
    const { container } = render(<Sparkline values={[0, 0]} label="Requests" />);
    expect(container.querySelector("circle")!.getAttribute("cy")).toBe("21");
  });
});
