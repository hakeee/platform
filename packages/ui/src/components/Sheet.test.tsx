import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent, SheetTitle } from "./Sheet.js";

describe("Sheet and the browser back button", () => {
  it("pushes a history entry while open and closes (only) on back", () => {
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>Log a lesson</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.getByText("Log a lesson")).toBeInTheDocument();
    expect((window.history.state as { uiSheet?: boolean } | null)?.uiSheet).toBe(true);

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closing programmatically steps back over its entry without closing anything else", () => {
    const onOpenChange = vi.fn();
    const { rerender, unmount } = render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>First</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    rerender(
      <Sheet open={false} onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>First</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    // The close came from the app (the ✕, a link, a save): no spurious onOpenChange(false) from our own back().
    expect(onOpenChange).not.toHaveBeenCalled();
    unmount();
  });
});
