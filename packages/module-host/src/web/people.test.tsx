// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeopleProvider, PersonName, useMe, usePeople, type PeopleSource } from "./people.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const known: Record<number, string> = { 1: "Tereza", 2: "Jan" };
let container: HTMLElement | undefined;
afterEach(() => container?.remove());

function mount(node: ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return container;
}

describe("people", () => {
  it("names people with one batched call, says 'you' for the current user, and lists everyone sorted", async () => {
    const names = vi.fn<PeopleSource["names"]>(async (ids) => ids.filter((id) => known[id]).map((id) => ({ id, name: known[id]! })));
    const list = async () => [
      { id: 2, name: "Jan" },
      { id: 1, name: "Tereza" },
      { id: 3, name: "Adam" },
    ];
    function Everyone() {
      return (
        <>
          {usePeople()
            ?.map((p) => p.name)
            .join(",")}
        </>
      );
    }
    const el = mount(
      <PeopleProvider me={1} source={{ names, list }}>
        <PersonName id={1} you="you" />|<PersonName id={2} />|<PersonName id={7} fallback="?" />|<PersonName id={2} />|
        <Everyone />
      </PeopleProvider>,
    );
    expect(el.textContent).toBe("you|#2|?|#2|"); // while loading
    await vi.waitFor(() => expect(el.textContent).toBe("you|Jan|?|Jan|Adam,Jan,Tereza"));
    expect(names).toHaveBeenCalledTimes(1);
    expect([...names.mock.calls[0]![0]].sort()).toEqual([1, 2, 7]);
  });

  it("works without a provider: no current user, ids instead of names", () => {
    function Me() {
      return <>{String(useMe())}</>;
    }
    const html = renderToString(
      <QueryClientProvider client={new QueryClient()}>
        <Me />|<PersonName id={4} />
      </QueryClientProvider>,
    );
    expect(html).toContain("undefined");
    expect(html).toContain("#4");
  });
});
