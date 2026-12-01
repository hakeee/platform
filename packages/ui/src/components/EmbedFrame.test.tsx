import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmbedFrame } from "./EmbedFrame.js";

describe("EmbedFrame", () => {
  it("frames the page and links to it", () => {
    const { container } = render(<EmbedFrame src="http://web.a.r.topolab.localhost:21300/" title="a web" />);
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe("http://web.a.r.topolab.localhost:21300/");
    expect(screen.getByRole("link", { name: /Open in tab/ }).getAttribute("target")).toBe("_blank");
    const before = container.querySelector("iframe");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(container.querySelector("iframe")).not.toBe(before);
  });
});
