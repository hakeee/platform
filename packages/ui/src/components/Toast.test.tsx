import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToast } from "./Toast.js";

function Trigger({ duration }: { duration?: number }) {
  const toast = useToast();
  const undo = vi.fn();
  return (
    <button type="button" onClick={() => toast({ title: "Saved", description: "Your changes are in.", action: { label: "Undo", onClick: undo }, duration })}>
      save
    </button>
  );
}

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows a toast in a live region and closes it after its time, unless hovered", () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("save"));
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveTextContent("SavedYour changes are in.");
    fireEvent.mouseEnter(region.querySelector("li")!);
    act(() => void vi.advanceTimersByTime(6000));
    expect(region).toHaveTextContent("Saved");
    fireEvent.mouseLeave(region.querySelector("li")!);
    act(() => void vi.advanceTimersByTime(5000));
    expect(region).toBeEmptyDOMElement();
  });

  it("closes from its button or action, keeps five at most, and does nothing without a provider", () => {
    render(
      <ToastProvider closeLabel="Zavřít">
        <Trigger duration={0} />
      </ToastProvider>,
    );
    for (let i = 0; i < 7; i++) fireEvent.click(screen.getByText("save"));
    expect(screen.getAllByText("Saved")).toHaveLength(5);
    fireEvent.click(screen.getAllByRole("button", { name: "Zavřít" })[0]!);
    fireEvent.click(screen.getAllByRole("button", { name: "Undo" })[0]!);
    expect(screen.getAllByText("Saved")).toHaveLength(3);
    const { result } = renderHook(() => useToast());
    expect(() => result.current({ title: "x" })()).not.toThrow();
  });
});
