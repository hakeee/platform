import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgendaList } from "./AgendaList.js";
import { stripes } from "./Swatch.js";

describe("AgendaList", () => {
  it("lists events by day and time, with the empty days said", () => {
    const onSelect = vi.fn();
    render(
      <AgendaList
        days={["2026-12-07", "2026-12-08"]}
        locale="en-GB"
        onSelect={onSelect}
        events={[
          { id: "b", date: "2026-12-07", time: "17:00", durationMinutes: 90, title: "Agility" },
          { id: "a", date: "2026-12-07", time: "09:00", durationMinutes: 60, title: "Puppies", subtitle: "Hall 1" },
        ]}
      />,
    );
    const monday = screen.getByRole("region", { name: "Monday 7 December" });
    expect(monday.textContent).toMatch(/09:00–10:00Puppies.*17:00–18:30Agility/);
    expect(screen.getByRole("region", { name: "Tuesday 8 December" }).textContent).toContain("Nothing planned");
    fireEvent.click(screen.getByRole("button", { name: /Puppies/ }));
    expect(onSelect.mock.calls[0]![0].id).toBe("a");
  });

  it("stripes several colours into one background", () => {
    expect(stripes([])).toBeNull();
    expect(stripes(["red"])).toBe("red");
    expect(stripes(["red", "blue"])).toBe("repeating-linear-gradient(135deg, red 0% 50%, blue 50% 100%)");
  });
});
