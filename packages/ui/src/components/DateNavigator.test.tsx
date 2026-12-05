import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { addDays, startOfWeek, todayIso } from "../lib/format.js";
import { DateNavigator, endOfPeriod, startOfPeriod } from "./DateNavigator.js";

describe("DateNavigator", () => {
  it("steps a week at a time and comes back to this one", () => {
    const onChange = vi.fn();
    const monday = startOfWeek(todayIso());
    render(<DateNavigator value={addDays(monday, 14)} onChange={onChange} locale="en-GB" />);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    fireEvent.click(screen.getByRole("button", { name: "This week" }));
    expect(onChange.mock.calls).toEqual([[addDays(monday, 7)], [monday]]);
  });

  it("knows where days, weeks and months start and end", () => {
    expect(startOfPeriod("2026-12-04", "week")).toBe("2026-11-30");
    expect(endOfPeriod("2026-11-30", "week")).toBe("2026-12-06");
    expect(startOfPeriod("2026-12-04", "month")).toBe("2026-12-01");
    expect(endOfPeriod("2026-02-01", "month")).toBe("2026-02-28");
    render(<DateNavigator unit="month" value="2026-12-04" onChange={() => {}} locale="en-GB" />);
    expect(screen.getByText("December 2026")).toBeInTheDocument();
  });
});
