import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AvailabilityGrid, pickedTime } from "./AvailabilityGrid.js";

describe("AvailabilityGrid", () => {
  it("lists the planned rows first and says when they're busy at the slot", () => {
    render(
      <AvailabilityGrid
        slot={{ time: "10:00", durationMinutes: 60 }}
        rows={[
          { id: "jan", label: "Jan", busy: [] },
          { id: "tereza", label: "Tereza", highlighted: true, busy: [{ id: 1, time: "10:30", durationMinutes: 60, title: "Puppies" }] },
        ]}
      />,
    );
    const rows = document.querySelectorAll("[data-availability-row]");
    expect(rows[0]!.textContent).toContain("Tereza");
    expect(rows[0]!.textContent).toContain("busy");
    expect(rows[1]!.textContent).not.toContain("busy");
  });

  it("picks the time where a row is tapped, in steps, inside the day", () => {
    expect(pickedTime(0.5, 7 * 60, 21 * 60)).toBe("14:00");
    expect(pickedTime(0.51, 7 * 60, 21 * 60)).toBe("14:15");
    expect(pickedTime(1, 7 * 60, 21 * 60)).toBe("20:45");
    const onPick = vi.fn();
    render(<AvailabilityGrid onPick={onPick} rows={[{ id: "hall", label: "Hall", busy: [] }]} />);
    const area = document.querySelector("[data-availability-row] > div")!;
    area.getBoundingClientRect = () => ({ left: 0, width: 140, top: 0, height: 40, right: 140, bottom: 40, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(area, { clientX: 70 });
    expect(onPick).toHaveBeenCalledWith("14:00");
    expect(screen.getByText("Hall")).toBeInTheDocument();
  });
});
