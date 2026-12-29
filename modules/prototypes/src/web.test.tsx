import { button, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { attuneContract } from "@hakeee/module-attune/contract";
import { createAttuneServer } from "@hakeee/module-attune/server";
import { collectionsContract } from "@hakeee/module-collections/contract";
import { createCollectionsServer } from "@hakeee/module-collections/server";
import collectionsWeb from "@hakeee/module-collections/web";
import { defineContract } from "@hakeee/module-host";
import { webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Bundle } from "./bundle.js";
import { prototypesContract } from "./contract.js";
import { CSP } from "./frame.js";
import type { PrototypeModel } from "./generate.js";
import { createPrototypesServer } from "./server.js";
import { createPrototypesWeb } from "./web.js";

afterEach(unmountWeb);
const shows = (s: string) => until(() => (document.body.textContent?.includes(s) ? true : Promise.reject(new Error(`no "${s}"`))));

const log: Bundle = {
  title: "Climbing log",
  description: "Log your sessions.",
  pieces: [
    { kind: "collection", key: "log", name: "Climbs", fields: [{ key: "route", label: "Route", kind: "text", required: true }] },
    { kind: "quickAdd", collection: "$log" },
    { kind: "list", collection: "$log", label: "Latest climbs", limit: 5 },
    { kind: "note", key: "goals", label: "Goals", text: "Send a 6a." },
    { kind: "reminder", text: "Log the week", weekdays: [0, 1, 2, 3, 4, 5, 6], time: "00:00" },
  ],
};
const withCode: Bundle = {
  ...log,
  pieces: [
    log.pieces[0]!,
    {
      kind: "app",
      html: "<p>Climbs app</p>",
      capabilities: [
        { kind: "read", collection: "$log" },
        { kind: "change", collection: "$log" },
      ],
    },
  ],
};
const model = (bundle: Bundle): PrototypeModel => ({
  name: "fake",
  kind: "local",
  generate: async (_c, r) => ({ text: JSON.stringify(r.system.includes("You write small personal apps") ? withCode : bundle) }),
});

// A home page showing the prototypes' components, the way an app would.
const homeContract = defineContract({ id: "home", version: 1, pages: { home: { path: "/home", params: z.object({}) } } });
const home = webModule({ contract: homeContract, requires: [prototypesContract] });
const homeWeb = home.define({
  pages: {
    home: () => (
      <div>
        <home.Component of={prototypesContract.components.DueReminders} />
        <home.Component of={prototypesContract.components.SketchButton} text="Keep a reading list" />
      </div>
    ),
  },
});

function setup(bundle = log, options: { cloud?: () => boolean } = {}) {
  const cloud = { ...model(bundle), name: "claude", kind: "cloud" as const };
  const t = createTestHost([
    createCollectionsServer(),
    createAttuneServer({ sources: [prototypesContract] }),
    createPrototypesServer({
      model: model(bundle),
      collections: collectionsContract,
      attune: attuneContract,
      ...(options.cloud ? { modelFor: () => (options.cloud!() ? cloud : undefined) } : {}),
    }),
  ]);
  t.unlock(1);
  const prototypesWeb = createPrototypesWeb({ collections: collectionsContract });
  const mount = (path: string) =>
    mountWeb(t, { serve: [prototypesContract, collectionsContract, attuneContract], modules: [prototypesWeb, collectionsWeb, homeWeb], path });
  return { ...t, mount, p: t.host.client(prototypesContract), lists: t.host.client(collectionsContract), me: t.as(1, 1) };
}

describe("prototypes web", () => {
  it("shows what goes along before a cloud model gets what I typed, asking which model when the button is pressed", async () => {
    let cloud = false;
    const t = setup(log, { cloud: () => cloud });
    t.mount("/prototypes");
    await shows("What would help?");
    await type(document.querySelector("textarea")!, "A log of my climbing");
    const sketchIt = await until(() => button("Sketch it"));
    cloud = true; // the route changed after the page loaded: the answer it has is stale
    await click(sketchIt);
    await shows("This goes to claude, off this machine");
    await shows("Also: which pages you open most");
    expect(await t.p.queries.list(t.me, {})).toEqual([]);
    // Send waits for the lists to be known, so what's listed is what goes.
    await click(
      await until(() => {
        const send = button("Send");
        if (send.disabled) throw new Error("Send is still disabled");
        return send;
      }),
    );
    await shows("Sketching");
    expect(await t.p.queries.list(t.me, {})).toHaveLength(1);
  });

  it("sketches what the person asks, previews it on sample data, and installs it", async () => {
    const t = setup();
    const web = t.mount("/prototypes");
    await shows("What would help?");
    await type(document.querySelector("textarea")!, "A log of my climbing");
    // The button is there once it's known which model would answer.
    await click(await until(() => button("Sketch it")));
    await shows("Sketching");
    await t.host.jobs.runDue();
    await web.refresh();
    await shows("Preview with sample data");
    // Sample entries in the list piece; adding goes to memory only.
    await shows("Route 1");
    await type(document.querySelector("form input")!, "Preview route");
    await click(button("Add"));
    await shows("Preview route");
    const [draft] = await t.p.queries.list(t.me, {});
    expect(await t.lists.queries.list(t.me, {})).toEqual([]);

    await click(button("Install"));
    await shows("In use");
    const lists = await t.lists.queries.list(t.me, {});
    expect(lists.map((l) => l.name)).toEqual(["Climbs"]);
    // The list's own quick add, for real now.
    await until(() => document.querySelector('form[aria-label="Climbs"]') ?? Promise.reject(new Error("no quick add")));
    await type(document.querySelector('form[aria-label="Climbs"] input')!, "Black Slab");
    await click(button("Add"));
    await until(async () =>
      (await t.lists.queries.entries(t.me, { collectionId: lists[0]!.id })).length === 1 ? true : Promise.reject(new Error("not added")),
    );
    expect((await t.p.queries.get(t.me, { id: draft!.id })).usedDays).toBe(1);

    // The reminder comes every day at midnight; made before the last one, it's due: on the home page until done.
    t.sqlite.prepare("UPDATE prototypes_reminder SET created_at = 0").run();
    web.open("/home");
    await shows("Log the week");
    await click(button("Done"));
    await until(() => (document.body.textContent?.includes("Log the week") ? Promise.reject(new Error("still due")) : true));
  });

  it("runs code in a sandboxed frame and answers it from sample data in a preview", async () => {
    const t = setup(withCode);
    const s = await t.p.commands.sketch(t.me, { text: "climbing app" });
    await t.host.jobs.runDue();
    await t.p.commands.buildCode(t.me, { id: s.id });
    await t.host.jobs.runDue();
    t.mount(`/prototypes/${s.id}`);
    await shows("It will be able to");
    await shows("Read the entries in its new list “Climbs”");
    await shows("Change and delete entries in its new list “Climbs” (asks you each time)");
    const frame = await until(() => document.querySelector("iframe") ?? Promise.reject(new Error("no frame")));
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    const doc = frame.getAttribute("srcdoc") ?? (frame as HTMLIFrameElement).srcdoc;
    expect(doc).toContain(CSP);
    expect(doc).toContain("<p>Climbs app</p>");

    const replies = talkTo(frame as HTMLIFrameElement);
    replies.send({ __prototype: 1, hello: true, guarded: true });
    replies.send({ __prototype: 1, id: 1, op: "entries", input: { collection: "$log" } });
    const answer = (await replies.next()) as { ok: boolean; value: { values: { route: string } }[] };
    expect(answer.ok).toBe(true);
    expect(answer.value[0]!.values.route).toBe("Route 1");
  });

  it("makes an installed prototype's calls as the person, asks before changing data, and gives nothing to an unguarded frame", async () => {
    const t = setup(withCode);
    const s = await t.p.commands.sketch(t.me, { text: "climbing app" });
    await t.host.jobs.runDue();
    await t.p.commands.install(t.me, { id: s.id, timeZone: "UTC" });
    const listId = (await t.p.queries.get(t.me, { id: s.id })).lists.log!;
    const entry = await t.lists.commands.add(t.me, { collectionId: listId, values: { route: "Real route" } });
    const web = t.mount(`/prototypes/${s.id}`);
    await shows("What it may do");
    let frame = await until(() => (document.querySelector("iframe") as HTMLIFrameElement) ?? Promise.reject(new Error("no frame")));
    let replies = talkTo(frame);
    replies.send({ __prototype: 1, hello: true, guarded: true });
    replies.send({ __prototype: 1, id: 1, op: "entries", input: { collection: "$log" } });
    expect(await replies.next()).toMatchObject({ ok: true, value: [{ values: { route: "Real route" } }] });

    // Deleting asks the person each time; a no is a refusal.
    const confirm = vi.fn(() => false);
    Object.assign(window, { confirm });
    replies.send({ __prototype: 1, id: 2, op: "remove", input: { id: entry.id } });
    expect(await replies.next()).toMatchObject({ ok: false, error: "not allowed this time" });
    expect(confirm).toHaveBeenCalled();
    confirm.mockReturnValue(true);
    replies.send({ __prototype: 1, id: 3, op: "remove", input: { id: entry.id } });
    expect(await replies.next()).toMatchObject({ ok: true, value: { removed: true } });
    // Not granted: asking the AI.
    replies.send({ __prototype: 1, id: 4, op: "ask", input: { prompt: "hi" } });
    expect(await replies.next()).toMatchObject({ ok: false });
    await web.refresh();
    await shows("refused");

    // A browser that can't block navigation gets no data.
    web.remount();
    frame = await until(() => (document.querySelector("iframe") as HTMLIFrameElement) ?? Promise.reject(new Error("no frame")));
    replies = talkTo(frame);
    replies.send({ __prototype: 1, hello: true, guarded: false });
    await shows("can't keep the prototype from leaving its box");
  });

  it("says why the person's own model can't be saved", async () => {
    const t = setup();
    t.mount("/prototypes/settings");
    await shows("The app's model: fake");
    await type(document.querySelector('input[type="url"]')!, "http://example.com");
    await type(document.querySelectorAll("form input")[1]!, "gpt");
    await click(button("Save"));
    await shows("it must start with https://");
  });

  it("sketches from another page's button", async () => {
    const t = setup();
    t.mount("/home");
    await click(await until(() => button("Sketch a prototype")));
    await shows("Sketching");
    expect((await t.p.queries.list(t.me, {}))[0]).toMatchObject({ status: "generating", origin: "asked" });
  });
});

/** Stands in for the frame's side of the bridge: messages from it, and what the page answers. */
function talkTo(frame: HTMLIFrameElement) {
  const win = frame.contentWindow!;
  const answers: unknown[] = [];
  const waiting: ((v: unknown) => void)[] = [];
  vi.spyOn(win, "postMessage").mockImplementation(((message: unknown) => {
    const next = waiting.shift();
    if (next) next(message);
    else answers.push(message);
  }) as never);
  return {
    send: (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: win as never })),
    next: () => (answers.length ? Promise.resolve(answers.shift()) : new Promise((resolve) => waiting.push(resolve))),
  };
}
