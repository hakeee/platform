/**
 * A browser DOM (happy-dom) for tests that render a module's web part against
 * its real server module, plus the few helpers those tests share. Import it
 * first, before React:
 *
 * ```ts
 * // (no @vitest-environment comment: the file runs in node)
 * import { click, type, submit, until } from "@hakeee/testing/dom";
 * ```
 *
 * Why not `@vitest-environment happy-dom`: that environment transforms every
 * module for the browser, so server code's `import.meta.url` stops being a
 * file URL and migrations folders can't be found. Here the server stays in
 * node and only the browser globals come from happy-dom.
 */
import { Window } from "happy-dom";
import { act } from "react";
import { vi } from "vitest";

const window = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
const define = (name: string, value: unknown) => Object.defineProperty(g, name, { value, configurable: true, writable: true });

// Node has its own Event, EventTarget and friends, but React dispatches on happy-dom's nodes, so these must be happy-dom's.
for (const name of [
  "document",
  "navigator",
  "location",
  "history",
  "Event",
  "EventTarget",
  "CustomEvent",
  "MessageEvent",
  "AbortController",
  "AbortSignal",
  "DOMException",
  "localStorage",
  "sessionStorage",
]) {
  define(name, w[name]);
}
for (const name of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "scrollTo"]) {
  define(name, (w[name] as (...args: unknown[]) => unknown).bind(window));
}
// Every other DOM constructor and constant (HTMLElement, NodeFilter, MutationObserver, …) node lacks.
for (const name of Object.getOwnPropertyNames(window)) {
  if (/^[A-Z]/.test(name) && !(name in g)) define(name, w[name]);
}
g.window = window;
g.IS_REACT_ACT_ENVIRONMENT = true;

export { window };

/**
 * Waits until `check` stops throwing, as data arrives. React's act warnings
 * are off while waiting, like Testing Library's `waitFor`: the updates come
 * from fetches, not from the test.
 */
export async function until<T>(check: () => T, timeout = 2000): Promise<T> {
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    return await vi.waitFor(check, { timeout });
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  }
}

export async function click(element: Element): Promise<void> {
  await act(async () => void element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as unknown as Event));
}

/** Types into a React-controlled input or textarea. */
export async function type(element: Element, value: string): Promise<void> {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Submits the form an element is in (like pressing Enter in it). */
export async function submit(element: Element): Promise<void> {
  const form = element.closest("form");
  if (!form) throw new Error("not inside a form");
  await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

/**
 * The element labelled `label`: by `aria-label`, or the control a `<label>`
 * with that text points at (`for`, as `Field` does) or wraps. A readable
 * failure lists what's on screen.
 */
export function byLabel<E extends Element = HTMLElement>(label: string, within: ParentNode = document.body): E {
  const found =
    within.querySelector<E & Element>(`[aria-label="${label.replace(/"/g, '\\"')}"]`) ??
    Array.from(within.querySelectorAll("label"))
      .filter((l) => l.textContent?.trim() === label)
      .map((l) => (l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector("input, textarea, select, button")))
      .find((e): e is HTMLElement => e !== null);
  if (!found) throw new Error(`nothing labelled "${label}" in: ${document.body.textContent}`);
  return found as E;
}

/** The button whose text or `aria-label` is `label`. */
export function button(label: string, within: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll("button")).find((b) => b.textContent === label || b.getAttribute("aria-label") === label);
  if (!found) throw new Error(`no button "${label}" in: ${(within as Element).textContent ?? document.body.textContent}`);
  return found;
}
