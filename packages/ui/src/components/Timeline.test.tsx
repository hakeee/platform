import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { addDays, startOfWeek, todayIso } from "../lib/format.js";
import { HATCH, Timeline, editedRange, type TimelineRow } from "./Timeline.js";

const monday = startOfWeek(todayIso());
const bar = (id: string) => document.querySelector<HTMLElement>(`[data-timeline-bar="${id}"]`)!;

describe("Timeline", () => {
  it("draws arrows between linked bars, red when the second starts before the first ends", () => {
    render(
      <Timeline
        columns={8}
        before={1}
        rows={[
          {
            id: "work",
            label: "Work",
            bars: [
              { id: "a", start: monday, end: addDays(monday, 6), text: "Order" },
              { id: "b", start: addDays(monday, 7), end: addDays(monday, 13), text: "Print" },
              { id: "c", start: addDays(monday, 3), end: addDays(monday, 9), text: "Hang" },
            ],
          },
        ]}
        links={[
          { from: "a", to: "b" },
          { from: "a", to: "c" },
          { from: "a", to: "gone" },
        ]}
      />,
    );
    const paths = [...document.querySelectorAll("[data-timeline-links] path[data-link]")];
    expect(paths.map((p) => [p.getAttribute("data-link"), p.hasAttribute("data-late")])).toEqual([
      ["a>b", false],
      ["a>c", true],
    ]);
  });

  it("places bars on the weeks they span, stacks overlapping ones and marks sessions and weeks off", () => {
    const open = vi.fn();
    render(
      <Timeline
        columns={12}
        before={2}
        rows={[
          {
            id: "agility",
            label: "Agility",
            bars: [
              {
                id: "spring",
                start: monday,
                end: addDays(monday, 21),
                tag: "8/10",
                onClick: open,
                marks: [
                  { date: monday, text: 1 },
                  { date: addDays(monday, 7), text: 2 },
                  { date: addDays(monday, 14), kind: "off" },
                  { date: addDays(monday, 21), text: 3 },
                ],
              },
              { id: "parallel", start: addDays(monday, 7), end: addDays(monday, 14), text: "Evening run" },
            ],
          },
        ]}
      />,
    );
    // Two weeks before this one: the spring term starts in the third column.
    expect(bar("spring").style.gridColumn).toBe("3 / 7");
    expect(bar("parallel").style.gridRow).toBe("2");
    const cells = bar("spring").querySelectorAll("button > span");
    expect([...cells].slice(0, 4).map((c) => c.textContent)).toEqual(["1", "2", "", "3"]);
    expect((cells[2] as HTMLElement).style.background).toContain("repeating-linear-gradient");
    expect(HATCH).toContain("var(--border)");
    expect(bar("spring").textContent).toContain("8/10");
    fireEvent.click(bar("spring").querySelector("button")!);
    expect(open).toHaveBeenCalled();
  });

  it("moves earlier and back, in days too, and says when there's nothing", () => {
    const onStartChange = vi.fn();
    const today = todayIso();
    const { rerender } = render(
      <Timeline unit="day" columns={14} start={addDays(today, -3)} onStartChange={onStartChange} rows={[]} emptyText="No tasks with dates." />,
    );
    expect(screen.getByText("No tasks with dates.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    expect(onStartChange).toHaveBeenLastCalledWith(addDays(today, -10));
    rerender(
      <Timeline unit="day" columns={14} rows={[{ id: 1, label: "Hana", bars: [{ id: "t", start: today, end: addDays(today, 2), text: "Course plan" }] }]} />,
    );
    expect(bar("t").style.gridColumn).toBe("8 / 11");
    expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
  });

  it("computes edited dates without letting an end pass the other", () => {
    const range = { start: "2026-12-07", end: "2026-12-09" };
    expect(editedRange(range, "move", 2)).toEqual({ start: "2026-12-09", end: "2026-12-11" });
    expect(editedRange(range, "move", -1, 7)).toEqual({ start: "2026-11-30", end: "2026-12-02" });
    expect(editedRange(range, "end", 3)).toEqual({ start: "2026-12-07", end: "2026-12-12" });
    expect(editedRange(range, "end", -5)).toEqual({ start: "2026-12-07", end: "2026-12-07" });
    expect(editedRange(range, "start", 9)).toEqual({ start: "2026-12-09", end: "2026-12-09" });
  });

  describe("editing", () => {
    const today = todayIso();
    const rows: TimelineRow[] = [
      { id: "project", label: "Project", locked: true, bars: [{ id: "p", start: today, end: addDays(today, 9), text: "Project" }] },
      { id: 1, label: "Hana", bars: [{ id: "a", start: today, end: addDays(today, 2), text: "Plan", editable: true }] },
      { id: 2, label: "Jan", bars: [{ id: "b", start: addDays(today, 4), end: addDays(today, 5), text: "Fixed" }] },
    ];
    // 14 day columns, 20px each, starting today.
    const lanes = () => document.querySelectorAll<HTMLElement>("[data-timeline-lane]");
    const measure = () =>
      lanes().forEach(
        (l) => (l.getBoundingClientRect = () => ({ left: 0, width: 280, top: 0, height: 44, right: 280, bottom: 44, x: 0, y: 0, toJSON: () => ({}) })),
      );
    const pointer = (type: string, target: EventTarget, clientX: number) =>
      act(() => void target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY: 10, button: 0 }), { pointerType: "mouse" })));

    it("drags a bar to other dates, resizes it, and leaves fixed bars alone", () => {
      const onBarChange = vi.fn();
      const open = vi.fn();
      render(
        <Timeline
          unit="day"
          columns={14}
          start={today}
          rows={rows.map((r) => (r.id === 1 ? { ...r, bars: [{ ...r.bars[0]!, onClick: open }] } : r))}
          onBarChange={onBarChange}
        />,
      );
      measure();
      const body = bar("a").querySelector<HTMLElement>("[data-bar-body]")!;
      pointer("pointerdown", body, 30);
      pointer("pointermove", window, 72);
      expect(bar("a").textContent).toContain("–"); // the dates it would get, while dragging
      pointer("pointerup", window, 72);
      expect(onBarChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), { start: addDays(today, 2), end: addDays(today, 4), rowId: 1 }, 1);
      fireEvent.click(body);
      expect(open).not.toHaveBeenCalled(); // a drag isn't a click

      pointer("pointerdown", bar("a").querySelector('[data-edge="end"]')!, 58);
      pointer("pointermove", window, 120);
      pointer("pointerup", window, 120);
      expect(onBarChange).toHaveBeenLastCalledWith(expect.anything(), { start: today, end: addDays(today, 5), rowId: 1 }, 1);

      expect(bar("b").querySelector("[data-edge]")).toBeNull();
      expect(bar("p").querySelector("[data-bar-body]")!.getAttribute("aria-keyshortcuts")).toBeNull();
    });

    it("moves with the keyboard, skipping locked rows, and cancels a drag with Escape", () => {
      const onBarChange = vi.fn();
      render(<Timeline unit="day" columns={14} start={today} rows={rows} onBarChange={onBarChange} rowChange />);
      const body = () => bar("a").querySelector<HTMLElement>("[data-bar-body]")!;
      fireEvent.keyDown(body(), { key: "ArrowRight", altKey: true });
      expect(onBarChange).toHaveBeenLastCalledWith(expect.anything(), { start: addDays(today, 1), end: addDays(today, 3), rowId: 1 }, 1);
      fireEvent.keyDown(body(), { key: "ArrowLeft", altKey: true, shiftKey: true });
      expect(onBarChange).toHaveBeenLastCalledWith(expect.anything(), { start: today, end: addDays(today, 1), rowId: 1 }, 1);
      fireEvent.keyDown(body(), { key: "ArrowDown", altKey: true });
      expect(onBarChange).toHaveBeenLastCalledWith(expect.anything(), { start: today, end: addDays(today, 2), rowId: 2 }, 1);
      onBarChange.mockClear();
      fireEvent.keyDown(body(), { key: "ArrowUp", altKey: true }); // only the locked project row is above
      fireEvent.keyDown(body(), { key: "ArrowRight" }); // without Alt the arrows are left alone
      expect(onBarChange).not.toHaveBeenCalled();

      measure();
      pointer("pointerdown", body(), 30);
      pointer("pointermove", window, 90);
      fireEvent.keyDown(window, { key: "Escape" });
      pointer("pointerup", window, 90);
      expect(onBarChange).not.toHaveBeenCalled();
      expect(bar("a").textContent).not.toContain("–");
    });

    it("keeps a dropped bar in place while the app saves", async () => {
      let finish = () => {};
      const onBarChange = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
      render(<Timeline unit="day" columns={14} start={today} rows={rows} onBarChange={onBarChange} />);
      fireEvent.keyDown(bar("a").querySelector("[data-bar-body]")!, { key: "ArrowRight", altKey: true });
      expect(bar("a").style.gridColumn).toBe("2 / 5");
      finish();
      await vi.waitFor(() => expect(bar("a").style.gridColumn).toBe("1 / 4"));
    });

    it("asks for a new bar where empty space is dragged across, not on locked rows", () => {
      const onCreate = vi.fn();
      render(<Timeline unit="day" columns={14} start={today} rows={rows} onCreate={onCreate} />);
      measure();
      const [projectLane, hanaLane] = [...lanes()];
      pointer("pointerdown", hanaLane!, 105);
      pointer("pointermove", window, 165);
      expect(document.querySelector<HTMLElement>("[data-timeline-draft]")!.style.gridColumn).toBe("6 / 10");
      pointer("pointerup", window, 165);
      expect(onCreate).toHaveBeenCalledWith(1, { start: addDays(today, 5), end: addDays(today, 8) });
      expect(document.querySelector("[data-timeline-draft]")).toBeNull();

      onCreate.mockClear();
      pointer("pointerdown", projectLane!, 105);
      pointer("pointerup", window, 105);
      pointer("pointerdown", bar("a").querySelector("[data-bar-body]")!, 10); // on a bar: not new
      pointer("pointerup", window, 10);
      expect(onCreate).not.toHaveBeenCalled();
    });
  });
});
