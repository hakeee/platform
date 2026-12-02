/**
 * A browser DOM (happy-dom) for tests that render a module's web part against
 * its real server module. Import it first, before React:
 *
 * ```ts
 * // (no @vitest-environment comment: the file runs in node)
 * import "@hakeee/testing/dom";
 * ```
 *
 * Why not `@vitest-environment happy-dom`: that environment transforms every
 * module for the browser, so server code's `import.meta.url` stops being a
 * file URL and migrations folders can't be found. Here the server stays in
 * node and only the globals React needs come from happy-dom.
 */
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
for (const name of [
  "document",
  "navigator",
  "location",
  "history",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "Node",
  "Text",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLFormElement",
  "HTMLSelectElement",
  "HTMLIFrameElement",
  "SVGElement",
  "Event",
  "UIEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "SubmitEvent",
  "CustomEvent",
  "MutationObserver",
  "DocumentFragment",
] as const) {
  const value = (window as unknown as Record<string, unknown>)[name];
  // Node's own globals (navigator, Event, CustomEvent) are read-only getters on some versions.
  Object.defineProperty(g, name, { value: typeof value === "function" && name.startsWith("request") ? value.bind(window) : value, configurable: true, writable: true });
}
g.window = window;
g.IS_REACT_ACT_ENVIRONMENT = true;

export { window };
