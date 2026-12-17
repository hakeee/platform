import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterChips } from "./FilterChips.js";

describe("FilterChips", () => {
  it("filters to a chip and back to any", () => {
    const onChange = vi.fn();
    render(
      <FilterChips
        label="Level"
        anyLabel="Any level"
        value="beginners"
        options={[
          { value: "beginners", label: "Beginners" },
          { value: "advanced", label: "Advanced" },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("radio", { name: "Beginners" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("radio", { name: "Any level" }));
    expect(onChange.mock.calls).toEqual([["advanced"], [null]]);
  });

  it("offers no 'any' chip when anyLabel is null, but still renders the options", () => {
    const onChange = vi.fn();
    render(
      <FilterChips
        label="Group by"
        anyLabel={null}
        value="name"
        options={[
          { value: "name", label: "Name" },
          { value: "service", label: "Service" },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole("radio", { name: "Any" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Name" })).toHaveAttribute("aria-checked", "true");
  });

  it("shows nothing when there's nothing to choose", () => {
    const { container } = render(<FilterChips label="Level" value={null} options={[{ value: 1, label: "Only one" }]} onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
