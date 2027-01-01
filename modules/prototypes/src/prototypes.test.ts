import { attuneContract } from "@hakeee/module-attune/contract";
import { createAttuneServer } from "@hakeee/module-attune/server";
import { captureContract } from "@hakeee/module-capture/contract";
import { createCaptureServer } from "@hakeee/module-capture/server";
import { collectionsContract } from "@hakeee/module-collections/contract";
import { createCollectionsServer } from "@hakeee/module-collections/server";
import type { Caller } from "@hakeee/module-host";
import { defineServerModule, type OperationEvent, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import type { Bundle } from "./bundle.js";
import { prototypesContract } from "./contract.js";
import { checkOwnUrl, lastDue, type ModelRequest, type PrototypeModel } from "./generate.js";
import { createPrototypesServer, type PrototypesOptions } from "./server.js";

const START = Date.parse("2026-12-14T09:00:00Z"); // a Monday
const DAY = 86_400_000;

const climbingLog: Bundle = {
  title: "Climbing log",
  description: "Log your sessions and see how often you climb.",
  pieces: [
    {
      kind: "collection",
      key: "log",
      name: "Climbs",
      fields: [
        { key: "route", label: "Route", kind: "text", required: true },
        { key: "grade", label: "Grade", kind: "choice", choices: ["5a", "6a", "7a"] },
      ],
    },
    { kind: "quickAdd", collection: "$log" },
    { kind: "chart", collection: "$log", label: "Climbs per week", by: "week", span: 8 },
    { kind: "prompt", key: "coach", label: "Coach me", text: "Look at my climbs and suggest what to try next.", collection: "$log" },
    { kind: "note", key: "goals", label: "Goals", text: "Send a 6a this winter." },
    { kind: "reminder", text: "Log this week's climbs", weekdays: [0], time: "18:00" },
    { kind: "pin", when: { weekday: 2, part: 3 } },
  ],
};
const app = (capabilities: unknown[]) => ({ kind: "app", html: "<button id=b>Go</button><script>app.entries('$log')</script>", capabilities });

/** A model that answers by what it's asked, and remembers what it saw. */
function fakeModel(overrides: { bundle?: unknown; code?: unknown; down?: boolean } = {}) {
  const seen: ModelRequest[] = [];
  const model: PrototypeModel = {
    name: "fake-local",
    kind: "local",
    async generate(_call, request) {
      seen.push(request);
      if (overrides.down) throw Object.assign(new Error("down"), { status: 503 });
      if (request.system.includes("find themes")) {
        const ids = [...request.prompt.matchAll(/^(\d+):/gm)].map((m) => Number(m[1]));
        return { text: JSON.stringify({ themes: [{ title: "Climbing", ideaIds: ids }] }), tokens: 50 };
      }
      if (request.system.includes("You write small personal apps"))
        return {
          text: JSON.stringify(
            overrides.code ?? {
              ...climbingLog,
              pieces: [climbingLog.pieces[0], app([{ kind: "read", collection: "$log" }, { kind: "add", collection: "$log" }, { kind: "store" }])],
            },
          ),
          tokens: 400,
        };
      if (request.system.includes("You design small personal features"))
        return { text: `Here it is: ${JSON.stringify(overrides.bundle ?? climbingLog)}`, tokens: 300 };
      return { text: `An answer about ${request.prompt.split("\n").length} lines.`, tokens: 20 };
    },
    unavailable: (error) => (error as { status?: number }).status === 503,
  };
  return { model, seen };
}

let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup(
  options: {
    model?: PrototypeModel;
    notify?: (call: Caller, m: { title: string; body: string; href: string }) => void;
    fetch?: typeof fetch;
    modelFor?: PrototypesOptions["modelFor"];
  } = {},
) {
  let clock = START;
  const fake = fakeModel();
  const events: OperationEvent[] = [];
  const active: Caller[] = [];
  const t = createTestHost(
    [
      createCollectionsServer({ now: () => clock }),
      createCaptureServer({ kinds: { journal: "Journal", idea: "Idea" }, now: () => clock }),
      createAttuneServer({ sources: [prototypesContract], limits: { learnDays: 0 }, now: () => clock }),
      createPrototypesServer({
        model: options.model ?? fake.model,
        collections: collectionsContract,
        attune: attuneContract,
        ideas: { source: captureContract, kinds: ["idea"] },
        ...(options.notify ? { notify: options.notify } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.modelFor ? { modelFor: options.modelFor } : {}),
        now: () => clock,
        logError: () => {},
      }),
      coordinator,
    ],
    { activeCallers: () => active, onOperation: (e) => void events.push(e), now: () => clock },
  );
  [1, 2].forEach(t.unlock);
  const me = t.as(1, 1);
  const p = t.host.client(prototypesContract);
  const lists = t.host.client(collectionsContract);
  const attune = t.host.client(attuneContract);
  const capture = t.host.client(captureContract);
  const work = () => t.host.jobs.runDue({ now: clock });
  /** `cloud`: what goes along was shown and I said yes (the web part's GoingAlong). */
  const sketched = async (text = "a climbing log", options: { cloud?: boolean } = {}) => {
    const s = await p.commands.sketch(me, { text, ...(options.cloud ? { cloud: true } : {}) });
    expect(s.status).toBe("generating");
    await work();
    return p.queries.get(me, { id: s.id });
  };
  const ideas = async (texts: string[], caller = me) => {
    await capture.commands.settle(caller, {});
    for (const [i, text] of texts.entries())
      await capture.commands.write(caller, { id: `idea-${caller.userId}-${i}-xxxx`, entry: { text, kind: "idea", capturedAt: new Date(clock).toISOString() } });
    await capture.commands.settle(caller, {});
  };
  /** A browser's minute of use: attune then looks for something to suggest. */
  const report = (caller = me) => {
    const today = new Date(clock).toISOString().slice(0, 10);
    return attune.commands.record(caller, {
      counts: [{ day: today, part: 1, kind: "page", place: { href: "/collections", contractId: "collections", page: "list" }, count: 1 }],
      places: [],
      nav: [],
      today,
      language: "en",
    });
  };
  return { ...t, me, p, lists, attune, capture, work, sketched, ideas, report, events, active, fake, tick: (ms: number) => (clock += ms), now: () => clock };
}

describe("prototypes: tier 1 bundles", () => {
  it("sketches from what the person asks, previews it, and installs it as one unit as them", async () => {
    const { p, me, lists, attune, sketched, fake } = setup();
    const draft = await sketched("I want to keep track of my climbing");
    expect(draft).toMatchObject({ status: "draft", tier: "bundle", origin: "asked", title: "Climbing log", ideas: ["I want to keep track of my climbing"] });
    // The model saw the ask, the pieces' shapes and the person's lists: no records.
    expect(fake.seen[0]!.prompt).toContain("What they asked for: I want to keep track of my climbing");
    expect(fake.seen[0]!.jsonSchema).toBeDefined();

    const installed = await p.commands.install(me, { id: draft.id, timeZone: "Europe/Prague" });
    expect(installed.status).toBe("installed");
    const full = await p.queries.get(me, { id: draft.id });
    const logId = full.lists.log!;
    expect((await lists.queries.get(me, { id: logId })).name).toBe("Climbs");
    expect(await p.queries.data(me, { id: draft.id })).toEqual({ "note:goals": "Send a 6a this winter." });
    const state = await attune.queries.state(me, {});
    expect(state.pins[0]).toMatchObject({ target: { kind: "pin", place: { href: `/prototypes/${draft.id}` } }, when: { weekday: 2, part: 3 } });
    // Listed on attune's learned page as one change, with undo.
    const learned = (await attune.queries.learned(me, {})).items;
    expect(learned.find((i) => i.target.kind === "source")).toMatchObject({
      status: "accepted",
      origin: "manual",
      target: { key: `prototype:${draft.id}`, title: "Climbing log" },
    });
  });

  it("undoes as one unit, keeping lists that have entries", async () => {
    const { p, me, lists, attune, sketched } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const logId = (await p.queries.get(me, { id: draft.id })).lists.log!;
    await lists.commands.add(me, { collectionId: logId, values: { route: "Arête" } });
    const item = (await attune.queries.learned(me, {})).items.find((i) => i.target.kind === "source")!;
    await attune.commands.undo(me, { id: item.id });
    expect((await p.queries.get(me, { id: draft.id })).status).toBe("removed");
    expect((await attune.queries.state(me, {})).pins).toEqual([]);
    expect(await p.queries.reminders(me, {})).toEqual([]);
    // The person's climbs stay.
    expect((await lists.queries.entries(me, { collectionId: logId })).map((e) => e.values.route)).toEqual(["Arête"]);

    const second = await sketched();
    await p.commands.install(me, { id: second.id, timeZone: "UTC" });
    const emptyId = (await p.queries.get(me, { id: second.id })).lists.log!;
    await p.commands.uninstall(me, { id: second.id });
    await expect(lists.queries.get(me, { id: emptyId })).rejects.toThrow(/no such collection/);
  });

  it("suggests a sketch from ideas on one theme through attune, once, and never the same ideas again", async () => {
    const { p, me, attune, ideas, work, report, active, capture, tick } = setup();
    active.push(me);
    await ideas(["Track which routes I climbed", "Note grades I sent", "Climb twice a week"]);
    await work();
    const [draft] = await p.queries.list(me, {});
    expect(draft).toMatchObject({ status: "draft", origin: "suggested" });
    expect(await report()).toEqual({ suggested: true });
    const [open] = (await attune.queries.state(me, {})).open;
    expect(open!.target).toMatchObject({
      kind: "source",
      contractId: "prototypes",
      key: `prototype:${draft!.id}`,
      title: "Try a sketch: Climbing log?",
      action: "Have a look",
    });
    expect(open!.target.kind === "source" && open!.target.why).toContain("Made from 3 of your ideas");
    // Accepting takes the person to the preview; installing from there is the same change on attune's page.
    await attune.commands.decide(me, { id: open!.id, decision: "accept" });
    await p.commands.install(me, { id: draft!.id, timeZone: "UTC" });
    const sources = (await attune.queries.learned(me, {})).items.filter((i) => i.target.kind === "source");
    expect(sources).toHaveLength(1);

    // The ideas it came from aren't sketched again, even after it's discarded.
    await attune.commands.undo(me, { id: sources[0]!.id });
    await p.commands.discard(me, { id: draft!.id });
    expect((await capture.queries.list(me, { kind: "idea" })).length).toBe(3);
    tick(DAY + 1);
    await work(); // the daily scan finds nothing new: those ideas were sketched already
    expect(await p.queries.list(me, {})).toEqual([]);
  });

  it("answers a prompt piece with the list's entries, and keeps the answer", async () => {
    const { p, me, lists, sketched, fake } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const logId = (await p.queries.get(me, { id: draft.id })).lists.log!;
    await lists.commands.add(me, { collectionId: logId, values: { route: "Arête", grade: "6a" } });
    const answer = await p.commands.ask(me, { id: draft.id, key: "coach" });
    expect(answer).toMatchObject({ model: "fake-local" });
    expect(fake.seen.at(-1)!.prompt).toContain('"route":"Arête"');
    expect((await p.queries.data(me, { id: draft.id }))["answer:coach"]).toBe(answer.text);
    await p.commands.saveNote(me, { id: draft.id, key: "goals", text: "7a by summer" });
    expect((await p.queries.data(me, { id: draft.id }))["note:goals"]).toBe("7a by summer");
    await expect(p.commands.saveNote(me, { id: draft.id, key: "nope", text: "x" })).rejects.toThrow(/no such note/);
  });

  it("refuses bundles naming lists that aren't the person's, and keeps why", async () => {
    const { p, me, lists, work } = setup({ model: fakeModel({ bundle: { ...climbingLog, pieces: [{ kind: "quickAdd", collection: 999 }] } }).model });
    await lists.commands.create(me, { name: "Books", fields: [{ key: "title", label: "Title", kind: "text" }] });
    const s = await p.commands.sketch(me, { text: "books" });
    await work();
    expect(await p.queries.get(me, { id: s.id })).toMatchObject({ status: "failed", error: "it named lists that aren't yours (999)" });
  });

  it("waits while the model is down instead of failing", async () => {
    const { p, me, work } = setup({ model: fakeModel({ down: true }).model });
    const s = await p.commands.sketch(me, { text: "anything" });
    await work();
    expect((await p.queries.get(me, { id: s.id })).status).toBe("generating");
  });
});

describe("prototypes: reminders", () => {
  it("are due at their time in the person's zone, shown until done, and sent once where the app can", async () => {
    const sent: string[] = [];
    const { p, me, sketched, tick, work, active } = setup({ notify: (_c, m) => void sent.push(`${m.title}: ${m.body}`) });
    active.push(me);
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "Europe/Prague" });
    expect((await p.queries.reminders(me, {}))[0]).toMatchObject({ text: "Log this week's climbs", due: false, weekdays: [0], time: "18:00" });
    tick(6 * DAY + 8 * 3600_000); // Sunday 17:00 UTC = 18:00 in Prague
    const [due] = await p.queries.reminders(me, {});
    expect(due).toMatchObject({ due: true, dueAt: "2026-12-20T17:00:00.000Z" });
    await work();
    await work();
    expect(sent).toEqual(["Climbing log: Log this week's climbs"]);
    expect((await p.commands.doneReminder(me, { id: due!.id })).due).toBe(false);
  });

  it("computes the latest time across days and zones", () => {
    expect(lastDue([1], "09:00", "UTC", Date.parse("2026-12-14T08:59:00Z"))).toBe(Date.parse("2026-12-07T09:00:00Z"));
    expect(lastDue([1], "09:00", "UTC", Date.parse("2026-12-14T09:00:00Z"))).toBe(Date.parse("2026-12-14T09:00:00Z"));
    expect(lastDue([3, 5], "07:30", "America/New_York", Date.parse("2026-12-18T13:00:00Z"))).toBe(Date.parse("2026-12-18T12:30:00Z"));
  });
});

describe("prototypes: tier 2 code", () => {
  it("builds code for a sketch, pins it by hash, and grants only what it asked for", async () => {
    const { p, me, work, sketched, sqlite } = setup();
    const draft = await sketched();
    await p.commands.buildCode(me, { id: draft.id });
    await work();
    const coded = await p.queries.get(me, { id: draft.id });
    expect(coded).toMatchObject({ status: "draft", tier: "code" });
    const preview = await p.queries.code(me, { id: draft.id });
    expect(preview.html).toContain("app.entries");

    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const installed = await p.queries.get(me, { id: draft.id });
    const logId = installed.lists.log!;
    expect(installed.grants).toEqual([{ kind: "read", collectionId: logId }, { kind: "add", collectionId: logId }, { kind: "store" }]);
    expect(installed.codeHash).toBe(preview.hash);

    // Anything but the pinned code never runs.
    sqlite.prepare("UPDATE prototypes_prototype SET code_hash = 'x' WHERE id = ?").run(draft.id);
    await expect(p.queries.code(me, { id: draft.id })).rejects.toThrow(/won't run/);
  });

  it("makes its calls as the person with a session limited to its grants, audited and logged", async () => {
    const { p, me, lists, work, sketched, events } = setup();
    const other = await lists.commands.create(me, { name: "Diary", fields: [{ key: "text", label: "Text", kind: "text" }] });
    await lists.commands.add(me, { collectionId: other.id, values: { text: "private" } });
    const draft = await sketched();
    await p.commands.buildCode(me, { id: draft.id });
    await work();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const id = draft.id;
    const added = (await p.commands.bridge(me, { id, op: "add", input: { collection: "$log", values: { route: "Slab" } } })).value as { id: number };
    expect((await p.commands.bridge(me, { id, op: "entries", input: { collection: "log" } })).value).toMatchObject([{ values: { route: "Slab" } }]);
    // Not granted: another list, changing entries, asking the AI.
    await expect(p.commands.bridge(me, { id, op: "entries", input: { collection: other.id } })).rejects.toMatchObject({ status: 403 });
    await expect(p.commands.bridge(me, { id, op: "remove", input: { id: added.id } })).rejects.toMatchObject({ status: 403 });
    await expect(p.commands.bridge(me, { id, op: "ask", input: { prompt: "hi" } })).rejects.toMatchObject({ status: 403 });
    await p.commands.bridge(me, { id, op: "save", input: { key: "streak", value: { weeks: 3 } } });
    expect((await p.commands.bridge(me, { id, op: "load", input: { key: "streak" } })).value).toEqual({ weeks: 3 });

    const log = await p.queries.activity(me, { id });
    expect(log.map((a) => `${a.op} ${a.outcome}`)).toEqual(["load ok", "save ok", "ask denied", "remove denied", "entries denied", "entries ok", "add ok"]);
    // The host saw who acted: the person, via the prototype.
    const via = events.filter((e) => e.via);
    expect(via.map((e) => `${e.action} ${e.outcome}`)).toEqual(["collections:add ok", "collections:entries ok"]);
    expect(via[0]).toMatchObject({ caller: { userId: 1 }, via: { id: `prototype:${id}`, label: "Climbing log" } });

    // Taken back: it can't add any more.
    await p.commands.revoke(me, { id, grant: { kind: "add", collectionId: (await p.queries.get(me, { id })).lists.log! } });
    await expect(p.commands.bridge(me, { id, op: "add", input: { collection: "$log", values: { route: "X" } } })).rejects.toMatchObject({ status: 403 });
  });

  it("a new version is a new sketch, taking over the lists when installed", async () => {
    const { p, me, lists, work, sketched } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const logId = (await p.queries.get(me, { id: draft.id })).lists.log!;
    await lists.commands.add(me, { collectionId: logId, values: { route: "Kept" } });
    const next = await p.commands.buildCode(me, { id: draft.id });
    expect(next).toMatchObject({ origin: "revision", replacesId: draft.id });
    await work();
    // The installed one keeps running until the person installs the new one.
    expect((await p.queries.get(me, { id: draft.id })).status).toBe("installed");
    await p.commands.install(me, { id: next.id, timeZone: "UTC" });
    expect((await p.queries.get(me, { id: draft.id })).status).toBe("removed");
    expect((await p.queries.get(me, { id: next.id })).lists.log).toBe(logId);
    expect((await lists.queries.entries(me, { collectionId: logId }))[0]!.values.route).toBe("Kept");
  });
});

describe("prototypes: a model per purpose (modelFor)", () => {
  it("asks the app's choice for what I start, never for what runs by itself (test 9)", async () => {
    const cloud = fakeModel();
    const claude: PrototypeModel = { ...cloud.model, name: "claude", kind: "cloud" };
    const asked: string[] = [];
    const t = setup({ modelFor: (_call, purpose, about) => (asked.push(`${purpose}:${about.prototypeId ?? ""}`), claude) });
    expect(await t.p.queries.modelOf(t.me, { purpose: "bundle" })).toEqual({ name: "claude", kind: "cloud", own: false });
    const draft = await t.sketched("a climbing log", { cloud: true });
    expect(cloud.seen).toHaveLength(1);
    expect(t.fake.seen).toHaveLength(0);
    expect(asked).toContain(`bundle:${draft.id}`);

    // The daily scan, and the sketch it starts, stay on the app's model whatever the choice.
    cloud.seen.length = 0;
    t.active.push(t.me); // schedules run for people who are around
    await t.ideas(["I want to log my climbs", "grades of my climbing routes", "how often do I go climbing"]);
    t.tick(DAY + 1);
    await t.work();
    await t.work();
    expect(t.fake.seen.some((r) => r.system.includes("find themes"))).toBe(true);
    expect(t.fake.seen.some((r) => r.system.includes("You design small personal features"))).toBe(true);
    expect(cloud.seen).toEqual([]);
    expect(asked.some((a) => a.startsWith("themes"))).toBe(false);
  });

  it("keeps the theme scan and the sketch it starts off the person's own provider too, even set to everything", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => (calls.push(url), new Response("{}", { status: 500 }))) as unknown as typeof fetch;
    const t = setup({ fetch: fetchImpl });
    await t.p.commands.saveSettings(t.me, { own: { baseUrl: "https://api.example.com/v1", model: "big" }, ownFor: "everything" });
    t.active.push(t.me);
    await t.ideas(["climb more", "log my climbs", "climbing grades"]);
    t.tick(DAY + 1);
    await t.work();
    await t.work();
    expect(t.fake.seen.some((r) => r.system.includes("find themes"))).toBe(true);
    expect(t.fake.seen.some((r) => r.system.includes("You design small personal features"))).toBe(true);
    expect(calls).toEqual([]); // nothing went to api.example.com: nobody saw what it would send
    // What I start myself still goes to my own provider, as I asked, once I've seen what goes along.
    await t.p.commands.sketch(t.me, { text: "a climbing log", cloud: true });
    await t.work();
    expect(calls).toHaveLength(1);
  });

  it("keeps the ideas with the prototype when they're left out of a code prompt, and may still use an unticked list", async () => {
    const t = setup();
    await t.lists.commands.create(t.me, { name: "Climbs", fields: [{ key: "note", label: "Note", kind: "text" }] });
    const draft = await t.sketched("a climbing log");
    const ideas = (await t.p.queries.get(t.me, { id: draft.id })).ideas;
    expect(ideas).toEqual(["a climbing log"]);
    t.fake.seen.length = 0;
    await t.p.commands.buildCode(t.me, { id: draft.id, ideas: false, lists: [] });
    await t.work();
    expect(t.fake.seen.at(-1)!.prompt).not.toContain("a climbing log\n");
    expect(t.fake.seen.at(-1)!.prompt).not.toContain("Their ideas");
    expect((await t.p.queries.get(t.me, { id: draft.id })).ideas).toEqual(ideas);
  });

  it("sends nothing to a cloud model I didn't see what goes along for, even when the route changed while it waited", async () => {
    const cloud = fakeModel();
    let route: "local" | "cloud" = "local";
    const t = setup({ modelFor: () => (route === "cloud" ? { ...cloud.model, name: "claude", kind: "cloud" } : undefined) });
    // Asked while local (no list shown), then the route changes before the job runs.
    const s = await t.p.commands.sketch(t.me, { text: "a climbing log" });
    route = "cloud";
    await t.work();
    expect(cloud.seen).toEqual([]);
    expect(await t.p.queries.get(t.me, { id: s.id })).toMatchObject({ status: "failed", error: expect.stringContaining("ask again") });
    // With the yes the list asks for, it goes.
    const again = await t.p.commands.sketch(t.me, { text: "a climbing log", cloud: true });
    await t.work();
    expect(cloud.seen).toHaveLength(1);
    expect((await t.p.queries.get(t.me, { id: again.id })).status).toBe("draft");
  });

  it("sends only the lists the person ticked", async () => {
    const t = setup();
    for (const name of ["Climbs", "Sleep"]) await t.lists.commands.create(t.me, { name, fields: [{ key: "note", label: "Note", kind: "text" }] });
    const s = await t.p.commands.sketch(t.me, { text: "a climbing log", lists: ["Climbs"] });
    await t.work();
    expect(t.fake.seen[0]!.prompt).toContain("Climbs");
    expect(t.fake.seen[0]!.prompt).not.toContain("Sleep");
    expect((await t.p.queries.get(t.me, { id: s.id })).status).toBe("draft");
  });
});

describe("prototypes: bring your own model", () => {
  it("keeps the key in the vault, uses it for code, counts tokens and stops at the budget", async () => {
    const calls: { url: string; auth: string | null; body: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: String(init.body) });
      const code = { ...climbingLog, pieces: [climbingLog.pieces[0], app([{ kind: "read", collection: "$log" }])] };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(code) } }], usage: { prompt_tokens: 600, completion_tokens: 500 } }));
    }) as unknown as typeof fetch;
    const { p, me, work, sketched, sqlite } = setup({ fetch: fetchImpl });
    await expect(p.commands.saveSettings(me, { own: { baseUrl: "http://api.example.com", model: "big" } })).rejects.toThrow(/https/);
    await expect(p.commands.saveSettings(me, { own: { baseUrl: "https://localhost:8080", model: "big" } })).rejects.toThrow(/private network/);
    const s = await p.commands.saveSettings(me, { own: { baseUrl: "https://api.example.com/v1/", model: "big", apiKey: "sk-secret" }, monthlyTokens: 1500 });
    expect(s).toMatchObject({ own: { baseUrl: "https://api.example.com/v1", model: "big", hasKey: true }, ownFor: "code", appModel: { name: "fake-local" } });
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM prototypes_settings").all())).not.toContain("sk-secret");

    const draft = await sketched(); // a bundle: the app's model
    expect(calls).toEqual([]);
    await p.commands.buildCode(me, { id: draft.id, cloud: true });
    await work();
    expect(calls[0]).toMatchObject({ url: "https://api.example.com/v1/chat/completions", auth: "Bearer sk-secret" });
    expect(calls[0]!.body).not.toContain("response_format");
    expect((await p.queries.settings(me, {})).usage).toMatchObject({ ownTokens: 1100 });
    const second = await sketched();
    await p.commands.buildCode(me, { id: second.id, cloud: true });
    await work();
    await work();
    expect((await p.queries.settings(me, {})).usage.ownTokens).toBe(2200);
    const third = await sketched();
    await p.commands.buildCode(me, { id: third.id, cloud: true });
    await work();
    expect(await p.queries.get(me, { id: third.id })).toMatchObject({ status: "failed", error: "your own model is over its monthly budget" });
  });

  it("checks addresses", () => {
    expect(checkOwnUrl("https://api.openai.com")).toBeUndefined();
    expect(checkOwnUrl("https://10.0.0.4")).toMatch(/private/);
    expect(checkOwnUrl("https://[::1]")).toMatch(/private/);
    expect(checkOwnUrl("https://user:pw@api.example.com")).toMatch(/user/);
    expect(checkOwnUrl("https://api.example.com", ["api.openai.com"])).toMatch(/only api.openai.com/);
  });
});

describe("prototypes: proving, sharing, templates", () => {
  it("offers sharing after four weeks in use, shares the description only, and publishes it as a template others install", async () => {
    const { p, me, as, lists, sketched, tick, report, attune } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    for (let i = 0; i < 29; i++) {
      tick(DAY);
      await p.commands.touch(me, { id: draft.id });
    }
    expect(await p.queries.suggestions(me, {})).toMatchObject([{ key: `share:${draft.id}`, href: `/prototypes/${draft.id}/share` }]);
    expect(await report()).toEqual({ suggested: true });
    expect((await attune.queries.state(me, {})).open[0]!.target).toMatchObject({ key: `share:${draft.id}` });

    await lists.commands.add(me, { collectionId: (await p.queries.get(me, { id: draft.id })).lists.log!, values: { route: "Secret crag" } });
    const share = await p.commands.share(me, { id: draft.id, includeIdea: false, credit: true });
    expect(share).toMatchObject({ status: "pending", idea: null, creditUserId: 1 });
    expect(JSON.stringify(share)).not.toContain("Secret crag");
    await expect(p.commands.share(me, { id: draft.id, includeIdea: true, credit: false })).rejects.toThrow(/shared already/);

    const owner = as(2, 1);
    expect((await p.queries.reviews(owner, {})).map((r) => r.id)).toEqual([share.id]);
    expect((await p.queries.brief(owner, { shareId: share.id })).markdown).toContain("modules/climbing-log");
    await p.commands.decideShare(owner, { id: share.id, decision: "publish", note: "Nice" });
    expect((await p.queries.shares(me, {}))[0]).toMatchObject({ status: "published", note: "Nice" });

    const [template] = await p.queries.templates(owner, {});
    expect(template).toMatchObject({ title: "Climbing log", creditUserId: 1 });
    const copy = await p.commands.installTemplate(owner, { id: template!.id });
    expect(copy).toMatchObject({ status: "draft", origin: "template" });
    await p.commands.install(owner, { id: copy.id, timeZone: "UTC" });
    // The copy has its own lists: nothing of the author's.
    const theirs = (await p.queries.get(owner, { id: copy.id })).lists.log!;
    expect(theirs).not.toBe((await p.queries.get(me, { id: draft.id })).lists.log);
    expect(await lists.queries.entries(owner, { collectionId: theirs })).toEqual([]);
  });

  it("turns the person's existing lists into list pieces when sharing", async () => {
    // A fresh database numbers the person's first list 1.
    const t2 = setup({
      model: fakeModel({
        bundle: {
          title: "Reading",
          description: "",
          pieces: [
            { kind: "quickAdd", collection: 1 },
            { kind: "pin", when: null },
          ],
        },
      }).model,
    });
    const books = await t2.lists.commands.create(t2.me, { name: "Books", fields: [{ key: "title", label: "Title", kind: "text" }] });
    expect(books.id).toBe(1);
    await t2.lists.commands.add(t2.me, { collectionId: books.id, values: { title: "Private" } });
    const draft = await t2.sketched();
    await t2.p.commands.install(t2.me, { id: draft.id, timeZone: "UTC" });
    const share = await t2.p.commands.share(t2.me, { id: draft.id, includeIdea: true, credit: false });
    expect(share.bundle.pieces).toEqual([
      { kind: "collection", key: "list_1", name: "Books", fields: [{ key: "title", label: "Title", kind: "text" }] },
      { kind: "quickAdd", collection: "$list_1" },
      { kind: "pin", when: null },
    ]);
    expect(share.idea).toBe("a climbing log");
    expect(JSON.stringify(share)).not.toContain("Private");
  });

  it("suggests removing what isn't used, and undoing that puts it back with its lists", async () => {
    const { p, me, lists, sketched, tick, report, attune } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const logId = (await p.queries.get(me, { id: draft.id })).lists.log!;
    await lists.commands.add(me, { collectionId: logId, values: { route: "Old" } });
    tick(31 * DAY);
    expect(await report()).toEqual({ suggested: true });
    const [open] = (await attune.queries.state(me, {})).open;
    expect(open!.target).toMatchObject({ key: `remove:${draft.id}`, title: "Remove Climbing log?" });
    await attune.commands.decide(me, { id: open!.id, decision: "accept" });
    expect((await p.queries.get(me, { id: draft.id })).status).toBe("removed");
    await attune.commands.undo(me, { id: open!.id });
    const back = await p.queries.get(me, { id: draft.id });
    expect(back).toMatchObject({ status: "installed", lists: { log: logId } });
    expect(await p.queries.reminders(me, {})).toHaveLength(1);
  });

  it("forgets a person on erasure, keeping published templates without their name", async () => {
    const { p, me, as, sketched, sqlite } = setup();
    const draft = await sketched();
    await p.commands.install(me, { id: draft.id, timeZone: "UTC" });
    const share = await p.commands.share(me, { id: draft.id, includeIdea: true, credit: true });
    await p.commands.decideShare(as(2, 1), { id: share.id, decision: "publish" });
    const exported = (await privacy.run("export", me, "user", 1)).find((r) => r.module === "prototypes")!.result as { prototypes: { bundle: Bundle }[] };
    expect(exported.prototypes[0]!.bundle.title).toBe("Climbing log");
    await privacy.run("erase", me, "user", 1);
    for (const table of ["prototypes_prototype", "prototypes_data", "prototypes_reminder", "prototypes_share", "prototypes_usage"])
      expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = 1`).get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT credit_user_id FROM prototypes_template").get()).toEqual({ credit_user_id: null });
  });
});
