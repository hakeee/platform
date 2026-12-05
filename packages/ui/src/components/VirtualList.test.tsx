import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { VirtualList } from "./VirtualList.js";

describe("VirtualList", () => {
  it("is a plain list below the threshold", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: i, name: `Row ${i}` }));
    render(
      <VirtualList items={items} rowKey={(r) => r.id} aria-label="Rows">
        {(r) => <span>{r.name}</span>}
      </VirtualList>,
    );
    expect(screen.getByRole("list", { name: "Rows" }).children).toHaveLength(5);
  });
  // The virtual path needs real layout (jsdom measures everything as 0 and the
  // virtualizer keeps re-measuring); the demo's gallery shows it with 5000 rows.
});
