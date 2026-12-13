import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { createTestHost } from "@hakeee/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureContract } from "./contract.js";
import { createCaptureServer } from "./server.js";
import { captureWeb } from "./web.js";

afterEach(unmountWeb);
beforeEach(() => localStorage.clear());

const text = () => document.body.textContent ?? "";
const shows = (s: string) => until(() => (text().includes(s) ? true : Promise.reject(new Error(`no "${s}" in: ${text()}`))));

function setup() {
  const t = createTestHost([createCaptureServer({ kinds: { idea: { en: "Idea", cs: "Nápad" }, feeling: { en: "Feeling", cs: "Pocit" } } })]);
  t.unlock(1);
  return t;
}

describe("capture web", () => {
  it("writes something down and finds it in the inbox, sealed on the way", async () => {
    const t = setup();
    mountWeb(t, { serve: [captureContract], modules: [captureWeb], path: "/capture" });
    await shows("Nothing here.");
    // The first unlocked visit published the person's sealing key; the device remembers it for offline use.
    await until(() => localStorage.getItem("capture.sealKey") ?? Promise.reject(new Error("no key yet")));

    await click(button("Feeling"));
    await type(byLabel("Write it down"), "Calm after the walk");
    await click(button("Save"));
    const inList = (s: string) => until(() => (document.querySelector("li")?.textContent?.includes(s) ? true : Promise.reject(new Error(`"${s}" not listed`))));
    await inList("Calm after the walk");
    expect(localStorage.getItem("capture.queue")).toBe("[]");
    const [entry] = await t.host.client(captureContract).queries.list(t.as(1, 1), {});
    expect(entry).toMatchObject({ kind: "feeling", text: "Calm after the walk" });

    await click(button("Done"));
    await shows("Nothing here.");
  });

  it("saves while locked and opens it once unlocked", async () => {
    const t = setup();
    // Unlocked once before, on this device: the key is known.
    const web = mountWeb(t, { serve: [captureContract], modules: [captureWeb], path: "/capture" });
    await until(() => localStorage.getItem("capture.sealKey") ?? Promise.reject(new Error("no key yet")));
    t.lock(1);
    web.remount({ unlocked: false });
    await shows("Unlock your vault to read your inbox.");

    await type(byLabel("Write it down"), "An idea while locked");
    await click(button("Save"));
    await shows("1 entry waits for you to unlock.");
    expect(await t.host.client(captureContract).queries.pending(t.as(1, 1), {})).toEqual({ waiting: 1 });
    expect(JSON.stringify(t.sqlite.prepare("SELECT * FROM capture_sealed").all())).not.toContain("locked");

    t.unlock(1);
    web.remount({ unlocked: true });
    await until(() => (document.querySelector("li")?.textContent?.includes("An idea while locked") ? true : Promise.reject(new Error("not listed"))));
  });

  it("asks for one unlock before it can seal anything", async () => {
    const t = setup();
    t.lock(1);
    mountWeb(t, { serve: [captureContract], modules: [captureWeb], path: "/capture", unlocked: false });
    await shows("Unlock once on this device");
    await type(byLabel("Write it down"), "nowhere to seal it");
    await click(button("Save"));
    expect(localStorage.getItem("capture.queue")).toBeNull();
  });

  it("on a page without HTTPS, has the server seal it and keeps nothing on the device", async () => {
    const t = setup();
    const web = mountWeb(t, { serve: [captureContract], modules: [captureWeb], path: "/capture" });
    await until(() => localStorage.getItem("capture.sealKey") ?? Promise.reject(new Error("no key yet")));
    Object.defineProperty(globalThis, "isSecureContext", { value: false, configurable: true });
    try {
      web.remount({ unlocked: true });
      await shows("This page isn't on HTTPS");
      await type(byLabel("Write it down"), "Typed over plain http");
      await click(button("Save"));
      await until(() => (document.querySelector("li")?.textContent?.includes("Typed over plain http") ? true : Promise.reject(new Error("not listed"))));
      expect(localStorage.getItem("capture.queue")).toBeNull();
    } finally {
      delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
    }
  });

  it("never seals with a key someone else left on a shared device", async () => {
    const t = setup();
    // Another person used this browser: their key is remembered here. This person has never unlocked.
    localStorage.setItem("capture.sealKey", Buffer.alloc(32, 7).toString("base64"));
    t.lock(1);
    mountWeb(t, { serve: [captureContract], modules: [captureWeb], path: "/capture", unlocked: false });
    await shows("Unlock once on this device");
    await type(byLabel("Write it down"), "not for them");
    await click(button("Save"));
    expect(localStorage.getItem("capture.queue")).toBeNull();
  });
});
