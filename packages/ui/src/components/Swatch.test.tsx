import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { autoSwatch, SWATCHES, SwatchLegend, SwatchPicker, swatchVar } from "./Swatch.js";

describe("swatches", () => {
  it("picks a colour, marks the chosen one and says who else has one", () => {
    const onChange = vi.fn();
    render(<SwatchPicker value="teal" onChange={onChange} taken={{ rose: ["Jan"] }} aria-label="Your colour" />);
    expect(screen.getAllByRole("radio")).toHaveLength(SWATCHES.length);
    expect(screen.getByRole("radio", { name: "teal" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "rose (also Jan)" }));
    expect(onChange).toHaveBeenCalledWith("rose");
  });

  it("gives ids stable, different colours and shows a legend", () => {
    expect(autoSwatch(3)).toBe(autoSwatch(3 + SWATCHES.length));
    expect(autoSwatch(1)).not.toBe(autoSwatch(2));
    expect(swatchVar("sky")).toBe("var(--swatch-sky)");
    const change = vi.fn();
    render(
      <SwatchLegend
        items={[
          { key: 1, label: "Hana", color: "sage", onClick: change },
          { key: 2, label: "Jan", color: "rose" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Hana" }));
    expect(change).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Jan" })).toBeNull();
  });
});
