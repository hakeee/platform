import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatDuration, TraceWaterfall, waterfallRows, type WaterfallSpan } from "./TraceWaterfall.js";

const spans: WaterfallSpan[] = [
  { spanId: "c", parentSpanId: "b", name: "SELECT notes_note", service: "demo", startMs: 1004, durationMs: 1 },
  { spanId: "a", name: "notes.list", service: "demo-web", startMs: 1000, durationMs: 10 },
  { spanId: "b", parentSpanId: "a", name: "POST /m/notes/rpc/:op", service: "demo", startMs: 1002, durationMs: 6, status: "error" },
  { spanId: "x", parentSpanId: "gone", name: "job notes.reindex", service: "demo", startMs: 1005, durationMs: 5 },
];

describe("waterfallRows", () => {
  it("orders spans under their parents and places bars on the trace's time", () => {
    const { rows, durationMs } = waterfallRows(spans);
    expect(rows.map((r) => [r.span.spanId, r.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["x", 0],
    ]);
    expect(durationMs).toBe(10);
    expect(rows[1]).toMatchObject({ offset: 0.2, width: 0.6 });
  });

  it("survives a span that names itself as parent", () => {
    expect(waterfallRows([{ spanId: "a", parentSpanId: "a", name: "loop", startMs: 0, durationMs: 1 }]).rows).toHaveLength(1);
  });
});

describe("TraceWaterfall", () => {
  it("shows each span with its service and duration, errors marked", () => {
    render(<TraceWaterfall spans={spans} />);
    expect(screen.getAllByRole("treeitem")).toHaveLength(4);
    expect(screen.getByText("4 spans")).toBeTruthy();
    expect(screen.getByText("POST /m/notes/rpc/:op").closest("[role=treeitem]")!.getAttribute("data-error")).toBe("true");
    expect(screen.getByText("6.0 ms")).toBeTruthy();
  });

  it("folds a span's descendants and reports the picked span", () => {
    const onSelect = vi.fn();
    render(<TraceWaterfall spans={spans} onSelect={onSelect} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Fold" })[0]!);
    expect(screen.queryByText("SELECT notes_note")).toBeNull();
    expect(screen.getAllByRole("treeitem")).toHaveLength(2);
    fireEvent.click(screen.getByText("job notes.reindex"));
    expect(onSelect).toHaveBeenCalledWith(spans[3]);
  });

  it("formats durations from microseconds to seconds", () => {
    expect([formatDuration(0.042), formatDuration(12.34), formatDuration(250), formatDuration(1250), formatDuration(42_000)]).toEqual([
      "0.04 ms",
      "12.3 ms",
      "250 ms",
      "1.25 s",
      "42.0 s",
    ]);
  });
});
