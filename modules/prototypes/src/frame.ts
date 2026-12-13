/**
 * The sandbox generated code runs in, and the messages it exchanges with the page. The code is an HTML fragment;
 * `frameDocument` wraps it in a document for `<iframe sandbox="allow-scripts allow-forms" srcdoc=…>`:
 *
 * - **An opaque origin** (no `allow-same-origin`): no cookies, storage or DOM of the app's.
 * - **No network:** a CSP of `default-src 'none'` with inline script and style only (`connect-src 'none'`, no
 *   frames, workers, forms going anywhere, `<base>`), DNS prefetching off, and the network constructors removed.
 * - **No leaving:** where the browser has the Navigation API, every navigation the frame starts is cancelled (a
 *   frame may otherwise navigate itself, with data in the URL). `hello.guarded` says whether it could; the page
 *   gives real data only to a guarded frame, and tears down one that loads twice.
 * - **One way out:** `window.app`, whose calls are messages to the page. The page checks each against what the
 *   person granted and makes it as them through the server (`prototypes.bridge`), which checks it again.
 *
 * Residual: a browser side channel this can't close in every browser (WebRTC from a nested blank frame, say) could
 * still carry what the code was granted. That's why grants are narrow (named lists, nothing outward-facing) and code
 * reaches the trusted app only through human review (graduation).
 */
import type { BridgeOp } from "./bundle.js";

export const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

/** Frame to page. */
export type FrameMessage =
  | { __prototype: 1; hello: true; guarded: boolean }
  | { __prototype: 1; height: number }
  | { __prototype: 1; id: number; op: BridgeOp; input: Record<string, unknown> };
/** Page to frame. */
export type PageMessage = { __prototype: 1; id: number; ok: true; value: unknown } | { __prototype: 1; id: number; ok: false; error: string };

export function isFrameMessage(data: unknown): data is FrameMessage {
  if (typeof data !== "object" || data === null || (data as { __prototype?: unknown }).__prototype !== 1) return false;
  const m = data as Record<string, unknown>;
  if (m.hello === true) return typeof m.guarded === "boolean";
  if ("height" in m) return typeof m.height === "number";
  return typeof m.id === "number" && typeof m.op === "string" && typeof m.input === "object" && m.input !== null;
}

/** Runs first in the frame, before the generated code. Kept as a string: it's never part of the app's bundle. */
const BOOTSTRAP = `(() => {
  "use strict";
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate",
    "WebTransport", "WebSocket", "EventSource", "XMLHttpRequest", "fetch", "Worker", "SharedWorker", "BroadcastChannel", "open"]) {
    try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch (e) {}
  }
  const nav = window.navigation;
  const guarded = !!(nav && typeof nav.addEventListener === "function");
  if (guarded) nav.addEventListener("navigate", (event) => { event.preventDefault(); });
  const page = window.parent;
  const post = (message) => page.postMessage(message, "*");
  const pending = new Map();
  let next = 1;
  window.addEventListener("message", (event) => {
    if (event.source !== page) return;
    const m = event.data;
    if (!m || m.__prototype !== 1 || !pending.has(m.id)) return;
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error));
  });
  const call = (op, input) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    post({ __prototype: 1, id, op, input });
  });
  const app = Object.freeze({
    collection: (collection) => call("collection", { collection }),
    entries: (collection, limit) => call("entries", { collection, limit }),
    add: (collection, values) => call("add", { collection, values }),
    edit: (id, values) => call("edit", { id, values }),
    remove: (id) => call("remove", { id }),
    ask: (prompt) => call("ask", { prompt }),
    load: (key) => call("load", { key }),
    save: (key, value) => call("save", { key, value }),
  });
  Object.defineProperty(window, "app", { value: app, configurable: false, writable: false });
  post({ __prototype: 1, hello: true, guarded });
  const report = () => post({ __prototype: 1, height: Math.ceil(document.documentElement.scrollHeight) });
  window.addEventListener("load", report);
  if (typeof ResizeObserver === "function") new ResizeObserver(report).observe(document.documentElement);
})();`;

const BASE_STYLE = `:root{color-scheme:light dark;font-family:system-ui,sans-serif;font-size:15px;line-height:1.45}
body{margin:0;padding:12px;background:transparent;color:CanvasText}
button,input,select,textarea{font:inherit}button{cursor:pointer}`;

/** Meta tags in the fragment could refresh (navigate) the frame or try another policy: they're taken out. */
const stripMeta = (html: string) => html.replace(/<meta\b[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "");

/** The frame's whole document around the generated fragment. */
export function frameDocument(html: string): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta http-equiv="x-dns-prefetch-control" content="off">',
    '<meta name="referrer" content="no-referrer">',
    `<style>${BASE_STYLE}</style>`,
    `<script>${BOOTSTRAP}</script>`,
    "</head><body>",
    stripMeta(html),
    "</body></html>",
  ].join("");
}

/** The `sandbox` attribute: scripts (and forms, which CSP keeps from going anywhere); no same origin, popups or top navigation. */
export const SANDBOX = "allow-scripts allow-forms";

/** What the generated code sees, for the model writing it. */
export const APP_API_DOC = `The code runs in a sandboxed frame with no network: fetch, XMLHttpRequest, WebSocket, links and forms that go anywhere don't work.
It reaches the person's data only through window.app (every call returns a Promise, and fails when the person didn't grant it):
- app.collection(list) -> { id, name, fields: [{ key, label, kind, choices? }] }   (needs "read")
- app.entries(list, limit?) -> [{ id, values: { [fieldKey]: value }, createdAt }]  newest first (needs "read")
- app.add(list, values) -> the new entry (needs "add")
- app.edit(entryId, values) -> the entry; app.remove(entryId) -> { removed }  (need "change"; the person confirms each)
- app.ask(prompt) -> { text }  an answer from the person's AI model (needs "ask")
- app.load(key) -> any JSON value or null; app.save(key, value)  the prototype's own small notes (need "store")
"list" is "$key" of a collection piece in the same bundle, or the id of one of the person's existing lists.
Field values: text and longText strings, number numbers, date "YYYY-MM-DD", choice a string, multiChoice an array of strings, yesNo booleans.
Write one HTML fragment (no <html>, <head> or <meta>): elements, a <style> and a <script>. Use buttons with click handlers, not form submits.`;
