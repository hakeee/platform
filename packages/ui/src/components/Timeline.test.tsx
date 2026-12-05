import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { addDays, startOfWeek, todayIso } from "../lib/format.js";
import { HATCH, Timeline } from "./Timeline.js";

const monday = startOfWeek(todayIso());
const bar = (id: string) => document.querySelector<HTMLElement>(`[data-timeline-bar="${id}"]`)!;

describe("Timeline", () => {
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
    const { rerender } = render(<Timeline unit="day" columns={14} start={addDays(today, -3)} onStartChange={onStartChange} rows={[]} emptyText="No tasks with dates." />);
    expect(screen.getByText("No tasks with dates.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    expect(onStartChange).toHaveBeenLastCalledWith(addDays(today, -10));
    rerender(<Timeline unit="day" columns={14} rows={[{ id: 1, label: "Hana", bars: [{ id: "t", start: today, end: addDays(today, 2), text: "Course plan" }] }]} />);
    expect(bar("t").style.gridColumn).toBe("8 / 11");
    expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();
  });
});
