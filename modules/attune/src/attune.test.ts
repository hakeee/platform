import { defineContract } from "@hakeee/module-host";
import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { defineKnobs, knobsQuery } from "@hakeee/module-kit/knobs";
import { applySuggestionCommand, revertSuggestionCommand, suggestionsQuery } from "@hakeee/module-kit/suggestions";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { attuneContract } from "./contract.js";
import { addDays } from "./detect.js";
import { createAttuneServer } from "./server.js";

const TODAY = "2026-12-14"; // a Monday
const DAY = 86_400_000;
const client = { href: "/clients/4", contractId: "clients", page: "detail" };

// A module with a knob, the way tasks would declare its default view.
const boardContract = defineContract({ id: "board", version: 1, queries: { knobs: knobsQuery } });
const boardKnobs = defineKnobs({
  view: {
    label: { en: "Opens on", cs: "Otevře se na" },
    default: "board",
    choices: [
      { value: "board", label: { en: "Board", cs: "Nástěnka" } },
      { value: "list", label: { en: "List", cs: "Seznam" } },
    ],
  },
});
const boardServer = defineServerModule({ contract: boardContract, implement: () => ({ queries: { knobs: boardKnobs.catalog }, commands: {} }) });

let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  let clock = Date.parse(`${TODAY}T08:00:00Z`);
  const t = createTestHost([boardServer, createAttuneServer({ knobs: [boardContract], now: () => clock }), coordinator]);
  const attune = t.host.client(attuneContract);
  [1, 2].forEach(t.unlock);
  const me = t.as(1, 1);
  /** A browser's report: pages by day and part, other activity on `busy` days. */
  const report = (
    input: { pages?: [string, number, typeof client?][]; busy?: string[]; choices?: [string, string][]; nav?: string[]; today?: string },
    caller = me,
  ) =>
    attune.commands.record(caller, {
      counts: [
        ...(input.pages ?? []).map(([day, part, place = client]) => ({ day, part, kind: "page" as const, place, count: 1 })),
        ...(input.busy ?? []).map((day) => ({ day, part: 2, kind: "command" as const, ref: "tasks.add", count: 1 })),
        ...(input.choices ?? []).map(([day, value]) => ({ day, part: 2, kind: "choice" as const, ref: `board.view=${value}`, count: 1 })),
      ],
      places: [],
      nav: input.nav ?? [],
      today: input.today ?? TODAY,
    });
  const days = (n: number, from = TODAY) => Array.from({ length: n }, (_, i) => addDays(from, -i));
  const mondays = (n: number) => Array.from({ length: n }, (_, i) => addDays(TODAY, -7 * i));
  const routine = () => report({ busy: days(42), pages: mondays(5).map((d) => [d, 1] as [string, number]) });
  return { ...t, attune, me, report, days, mondays, routine, tick: (ms: number) => (clock += ms) };
}

describe("attune", () => {
  it("suggests pinning a weekly routine, says why, and pins it when accepted", async () => {
    const { attune, me, routine } = setup();
    expect(await routine()).toEqual({ suggested: true });
    const { open } = await attune.queries.state(me, {});
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      surface: "home",
      status: "proposed",
      origin: "suggested",
      target: { kind: "pin", place: client },
      when: { weekday: 1, part: 1 },
      reason: { code: "routine", hits: 5, of: 6 },
    });
    await attune.commands.decide(me, { id: open[0]!.id, decision: "accept" });
    const state = await attune.queries.state(me, {});
    expect(state.open).toEqual([]);
    expect(state.pins.map((p) => p.target)).toEqual([{ kind: "pin", place: client }]);
    // Pinned already: not suggested again.
    expect(await routine()).toEqual({ suggested: false });
  });

  it("waits until it has a week to go on, and never changes anything by itself", async () => {
    const { attune, me, report, mondays } = setup();
    expect(await report({ busy: [TODAY], pages: [[TODAY, 1]] })).toEqual({ suggested: false });
    // Lots of evidence, all from this week: still learning.
    expect(await report({ pages: Array.from({ length: 6 }, (_, i) => [addDays(TODAY, -i), 1] as [string, number]) })).toEqual({ suggested: false });
    const state = await attune.queries.state(me, {});
    expect([state.pins, state.hidden, state.knobs]).toEqual([[], [], []]);
    expect(mondays(1)).toEqual([TODAY]);
  });

  it("keeps one suggestion open at a time and a few a week; 'not now' waits longer each time", async () => {
    const { attune, me, report, days, routine, tick } = setup();
    await routine();
    // A second habit (a daily page) waits while the first is open.
    const other = { href: "/projects/9", contractId: "tasks", page: "project" };
    expect(await report({ pages: days(12).map((d) => [d, 2, other] as [string, number, typeof other]) })).toEqual({ suggested: false });
    const [first] = (await attune.queries.state(me, {})).open;
    await attune.commands.decide(me, { id: first!.id, decision: "later" });
    expect(await report({})).toEqual({ suggested: true });
    const [second] = (await attune.queries.state(me, {})).open;
    expect(second!.target).toMatchObject({ kind: "pin", place: other });
    await attune.commands.decide(me, { id: second!.id, decision: "never" });

    // "Not now" came back after 7 days; put off again, it waits 14.
    tick(7 * DAY);
    expect(await routine()).toEqual({ suggested: true });
    const [back] = (await attune.queries.state(me, {})).open;
    expect(back!.id).toBe(first!.id);
    await attune.commands.decide(me, { id: back!.id, decision: "later" });
    tick(8 * DAY);
    expect(await routine()).toEqual({ suggested: false });
    tick(7 * DAY);
    expect(await routine()).toEqual({ suggested: true });
    // "Never" stays never.
    expect((await attune.queries.state(me, {})).open[0]!.id).toBe(first!.id);
  });

  it("stops at the weekly limit", async () => {
    const { attune, me, report, days } = setup();
    for (let i = 0; i < 4; i++) {
      const place = { href: `/things/${i}`, contractId: "things", page: "detail" };
      const r = await report({ busy: days(14), pages: days(12).map((d) => [d, 1, place] as [string, number, typeof place]) });
      expect(r.suggested).toBe(i < 3);
      const open = (await attune.queries.state(me, {})).open[0];
      if (open) await attune.commands.decide(me, { id: open.id, decision: "never" });
    }
  });

  it("undoes a change, and doesn't suggest it again for a long while", async () => {
    const { attune, me, routine, tick } = setup();
    await routine();
    const [s] = (await attune.queries.state(me, {})).open;
    await attune.commands.decide(me, { id: s!.id, decision: "accept" });
    await expect(attune.commands.decide(me, { id: s!.id, decision: "never" })).rejects.toThrow(/waiting for a decision/);
    await attune.commands.undo(me, { id: s!.id });
    expect((await attune.queries.state(me, {})).pins).toEqual([]);
    await expect(attune.commands.undo(me, { id: s!.id })).rejects.toThrow(/in place/);
    tick(30 * DAY);
    expect(await routine()).toEqual({ suggested: false });
    tick(61 * DAY);
    // 91 days on, a habit that still holds may be suggested once more.
    expect(await routine()).toEqual({ suggested: true });
  });

  it("lets a declined suggestion be reconsidered", async () => {
    const { attune, me, routine } = setup();
    await routine();
    const [s] = (await attune.queries.state(me, {})).open;
    await attune.commands.decide(me, { id: s!.id, decision: "never" });
    expect(await routine()).toEqual({ suggested: false });
    await attune.commands.reconsider(me, { id: s!.id });
    expect(await routine()).toEqual({ suggested: true });
  });

  it("suggests hiding a nav entry never used, and a knob value chosen again and again", async () => {
    const { attune, me, report, days } = setup();
    await report({ busy: days(50), nav: ["/reports"] });
    const [hide] = (await attune.queries.state(me, {})).open;
    expect(hide).toMatchObject({ target: { kind: "hide", href: "/reports" }, reason: { code: "unused", days: 45 } });
    await attune.commands.decide(me, { id: hide!.id, decision: "accept" });
    expect((await attune.queries.state(me, {})).hidden).toEqual(["/reports"]);

    expect(await report({ choices: [days(1)[0]!, days(3)[2]!, days(6)[5]!].map((d) => [d, "list"] as [string, string]), nav: ["/reports"] })).toEqual({
      suggested: true,
    });
    const [knob] = (await attune.queries.state(me, {})).open;
    expect(knob).toMatchObject({ target: { kind: "knob", contractId: "board", key: "view", value: "list" }, reason: { code: "settled", hits: 3 } });
    await attune.commands.decide(me, { id: knob!.id, decision: "accept" });
    expect((await attune.queries.state(me, {})).knobs).toEqual([{ contractId: "board", key: "view", value: "list" }]);
    expect(await attune.queries.knobCatalog(me, { language: "cs" })).toEqual([
      expect.objectContaining({ contractId: "board", key: "view", label: "Otevře se na", default: "board" }),
    ]);
  });

  it("pins by hand, once per page", async () => {
    const { attune, me } = setup();
    const a = await attune.commands.pin(me, { place: client });
    expect(await attune.commands.pin(me, { place: client })).toEqual(a);
    expect(a).toMatchObject({ origin: "manual", status: "accepted", reason: null });
    await expect(attune.commands.pin(me, { surface: "elsewhere", place: client })).rejects.toThrow(/no surface/);
  });

  it("records nothing while paused, and forgets on request", async () => {
    const { attune, me, report, routine, sqlite } = setup();
    await attune.commands.setPaused(me, { paused: true });
    expect(await routine()).toEqual({ suggested: false });
    expect((await attune.queries.learned(me, {})).activeDays).toBe(0);
    await attune.commands.setPaused(me, { paused: false });
    await routine();
    await attune.commands.pin(me, { place: { href: "/x", contractId: "x", page: "x" } });
    const learned = await attune.queries.learned(me, {});
    expect(learned).toMatchObject({ paused: false, since: addDays(TODAY, -41), activeDays: 42 });
    expect(learned.places[0]).toEqual({ ...client, days: 5 });
    expect(learned.items).toHaveLength(2);

    expect(await attune.commands.forget(me, {})).toEqual({ removed: 1 });
    const after = await attune.queries.learned(me, {});
    expect([after.activeDays, after.items.map((i) => i.origin)]).toEqual([0, ["manual"]]);
    await attune.commands.forget(me, { everything: true });
    expect(sqlite.prepare("SELECT count(*) AS n FROM attune_item").get()).toEqual({ n: 0 });
    await report({ busy: [TODAY] });
  });

  it("keeps what it learned encrypted, per person and org", async () => {
    const { attune, me, as, routine, sqlite, lock } = setup();
    await routine();
    const raw = JSON.stringify(sqlite.prepare("SELECT * FROM attune_person").all()) + JSON.stringify(sqlite.prepare("SELECT * FROM attune_item").all());
    expect(raw).not.toContain("clients");
    expect((await attune.queries.state(as(2, 1), {})).open).toEqual([]);
    expect((await attune.queries.state(as(1, 2), {})).open).toEqual([]);
    const [s] = (await attune.queries.state(me, {})).open;
    await expect(attune.commands.decide(as(2, 1), { id: s!.id, decision: "accept" })).rejects.toThrow(/no such change/);
    lock(1);
    await expect(attune.queries.state(me, {})).rejects.toThrow(/locked/);
    // Pause and forget work locked: they read and decrypt nothing.
    expect(await attune.commands.setPaused(me, { paused: true })).toEqual({ paused: true });
  });

  it("measures suggestions accepted, undone and declined, as the caller", async () => {
    const { attune, me, routine } = setup();
    await routine();
    const [s] = (await attune.queries.state(me, {})).open;
    await attune.commands.decide(me, { id: s!.id, decision: "accept" });
    await attune.commands.undo(me, { id: s!.id });
    const period = { from: addDays(TODAY, -1), to: TODAY };
    expect((await attune.queries.measure(me, { metric: "accepted", ...period })).total).toBe(1);
    expect((await attune.queries.measure(me, { metric: "undone", ...period })).total).toBe(1);
    expect((await attune.queries.measure(me, { metric: "inPlace", ...period })).total).toBe(0);
    expect((await attune.queries.metrics(me, { language: "cs" })).map((m) => m.label)).toContain("Přijaté návrhy");
  });

  it("exports a person's own data decrypted, and erases it", async () => {
    const { attune, me, routine, lock, unlock } = setup();
    await routine();
    lock(1);
    const locked = JSON.stringify(await privacy.run("export", me as never, "user", 1));
    expect(locked).not.toContain("/clients/4");
    expect(locked).toContain("encrypted with the person's vault");
    unlock(1);
    expect(JSON.stringify(await privacy.run("export", me as never, "user", 1))).toContain("/clients/4");
    await privacy.run("erase", me as never, "user", 1);
    expect(await attune.queries.learned(me, {})).toMatchObject({ activeDays: 0, items: [] });
  });
});

// A suggestion source, the way prototypes offers a sketch: attune shows it within its limits and calls back.
const ideasContract = defineContract({
  id: "ideas",
  version: 1,
  queries: { suggestions: suggestionsQuery },
  commands: { applySuggestion: applySuggestionCommand, revertSuggestion: revertSuggestionCommand },
});
function withSource() {
  const calls: string[] = [];
  let offered = [{ key: "draft:1", title: "Sketch a climbing log?", why: "You wrote down 4 ideas about climbing.", action: "Have a look", href: "/ideas/1" }];
  const ideasServer = defineServerModule({
    contract: ideasContract,
    implement: () => ({
      queries: { suggestions: (_call, { language }) => (language === "cs" ? offered.map((o) => ({ ...o, title: "Načrtnout deník lezení?" })) : offered) },
      commands: {
        applySuggestion: (_call, { key }) => (calls.push(`apply ${key}`), { href: "/ideas/1" }),
        revertSuggestion: (_call, { key }) => (calls.push(`revert ${key}`), { reverted: true }),
      },
    }),
  });
  const t = createTestHost([ideasServer, createAttuneServer({ sources: [ideasContract] })]);
  t.unlock(1);
  const attune = t.host.client(attuneContract);
  const me = t.as(1, 1);
  const days = Array.from({ length: 10 }, (_, i) => addDays(TODAY, -i));
  const report = (language?: string) =>
    attune.commands.record(me, {
      counts: days.map((day) => ({ day, part: 2, kind: "command" as const, ref: "tasks.add", count: 1 })),
      places: [],
      nav: [],
      today: TODAY,
      ...(language ? { language } : {}),
    });
  return { attune, me, report, calls, offer: (o: typeof offered) => (offered = o) };
}

describe("attune with suggestion sources", () => {
  it("shows a source's suggestion in the person's language, and calls it back on yes and on undo", async () => {
    const { attune, me, report, calls } = withSource();
    expect(await report("cs")).toEqual({ suggested: true });
    const [open] = (await attune.queries.state(me, {})).open;
    expect(open).toMatchObject({ origin: "suggested", target: { kind: "source", contractId: "ideas", key: "draft:1", title: "Načrtnout deník lezení?" } });
    // One open at a time: nothing more while it waits.
    expect(await report()).toEqual({ suggested: false });
    await attune.commands.decide(me, { id: open!.id, decision: "accept" });
    expect(calls).toEqual(["apply draft:1"]);
    await attune.commands.undo(me, { id: open!.id });
    expect(calls).toEqual(["apply draft:1", "revert draft:1"]);
    expect((await attune.queries.learned(me, {})).items[0]).toMatchObject({ status: "undone" });
  });

  it("keeps a source's never, and lists changes made in the source with undo", async () => {
    const { attune, me, report, calls, offer } = withSource();
    await report();
    const [open] = (await attune.queries.state(me, {})).open;
    await attune.commands.decide(me, { id: open!.id, decision: "never" });
    expect(await report()).toEqual({ suggested: false });

    // Installed from the module's own page: listed here, undone through the source.
    offer([]);
    const noted = await attune.commands.note(me, { contractId: "ideas", key: "proto:7", title: "Reading list", why: "Made from 2 ideas." });
    expect(noted).toMatchObject({ status: "accepted", origin: "manual", target: { kind: "source", title: "Reading list" } });
    await attune.commands.undo(me, { id: noted.id });
    expect(calls).toEqual(["revert proto:7"]);
    // Noted again, then removed in the module itself: it stops being in place without a call back.
    await attune.commands.note(me, { contractId: "ideas", key: "proto:7", title: "Reading list", why: "" });
    expect(await attune.commands.drop(me, { contractId: "ideas", key: "proto:7" })).toEqual({ dropped: 1 });
    expect(calls).toEqual(["revert proto:7"]);
    await expect(attune.commands.note(me, { contractId: "nope", key: "x:1", title: "X", why: "" })).rejects.toThrow(/isn't a suggestion source/);
  });

  it("pins by hand with a time it matters most", async () => {
    const { attune, me } = withSource();
    const place = { href: "/prototypes/3", contractId: "prototypes", page: "detail" };
    const pin = await attune.commands.pin(me, { place, when: { weekday: 2, part: 3 } });
    expect(pin).toMatchObject({ status: "accepted", when: { weekday: 2, part: 3 } });
    expect((await attune.commands.pin(me, { place, when: { weekday: 0, part: 3 } })).when).toEqual({ weekday: 0, part: 3 });
    expect((await attune.queries.state(me, {})).pins).toHaveLength(1);
  });

  it("refuses a source without the operations", () => {
    expect(() => createAttuneServer({ sources: [boardContract] })).toThrow(/has no suggestions operation/);
  });
});
