import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { layoutMap, ServiceMap, type MapEdge, type MapNode } from "./ServiceMap.js";

const nodes: MapNode[] = [
  { name: "sqlite", external: true },
  { name: "demo", requests: 380, errors: 2, p95Ms: 11 },
  { name: "demo-web", requests: 0 },
  { name: "127.0.0.1:8123", external: true },
];
const edges: MapEdge[] = [
  { from: "demo-web", to: "demo", calls: 195, errors: 2, p95Ms: 31 },
  { from: "demo", to: "sqlite", calls: 9159 },
  { from: "demo", to: "127.0.0.1:8123", calls: 40 },
];

describe("ServiceMap", () => {
  it("puts callers left of what they call", () => {
    const at = Object.fromEntries(layoutMap(nodes, edges).map((p) => [p.name, p.column]));
    expect(at).toEqual({ "demo-web": 0, demo: 1, sqlite: 2, "127.0.0.1:8123": 2 });
  });

  it("survives a cycle", () => {
    const cols = layoutMap(
      [{ name: "a" }, { name: "b" }],
      [
        { from: "a", to: "b", calls: 1 },
        { from: "b", to: "a", calls: 1 },
      ],
    );
    expect(cols).toHaveLength(2);
  });

  it("draws services with their health and calls with their counts, failures marked; picks a service", () => {
    const onSelect = vi.fn();
    const { container } = render(<ServiceMap nodes={nodes} edges={edges} onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: "demo: 380 req · 2 failed · p95 11.0 ms" })).toBeTruthy();
    expect(screen.getByText("195 calls · 2 failed")).toBeTruthy();
    expect(screen.getByText("9,159 calls")).toBeTruthy();
    expect(container.querySelector('[data-node="demo"] rect')!.getAttribute("stroke")).toBe("var(--chart-critical)");
    fireEvent.click(screen.getByRole("button", { name: /^sqlite/ }));
    expect(onSelect).toHaveBeenCalledWith("sqlite");
    fireEvent.keyDown(screen.getByRole("button", { name: /^demo-web/ }), { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith("demo-web");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
  });
});
