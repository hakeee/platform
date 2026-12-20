import { button, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { useKnob, webModule } from "@hakeee/module-host/web";
import { defineKnobs, knobsQuery } from "@hakeee/module-kit/knobs";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { attuneContract } from "./contract.js";
import { addDays } from "./detect.js";
import { createAttuneServer } from "./server.js";
import { AttuneProvider, attuneWeb } from "./web.js";

const TODAY = "2026-12-14"; // a Monday

// An app with clients (an entity, so pins are named by the record) and a board knob.
const appContract = defineContract({
  id: "app",
  version: 1,
  queries: {
    labels: { input: z.object({ ids: z.array(z.number()) }), output: z.array(z.object({ id: z.number(), label: z.string().nullable() })), vault: false },
    knobs: knobsQuery,
  },
  pages: {
    home: { path: "/home", params: z.object({}) },
    client: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) },
  },
  entities: { client: { page: "client", labels: "labels" } },
});
const knobs = defineKnobs({
  view: {
    label: "Board opens on",
    default: "board",
    choices: [
      { value: "board", label: "Board" },
      { value: "list", label: "List" },
    ],
  },
});
const appServer = defineServerModule({
  contract: appContract,
  implement: () => ({ queries: { labels: (_c, { ids }) => ids.map((id) => ({ id, label: `Client ${id}` })), knobs: knobs.catalog }, commands: {} }),
});
const app = webModule({ contract: appContract, requires: [attuneContract] });
function BoardView() {
  const view = useKnob(appContract, "view", "board", knobs.values("view"));
  return <p>board view: {view.value}</p>;
}
const appWeb = app.define({
  pages: {
    home: () => (
      <AttuneProvider flushMs={10}>
        <app.Component of={attuneContract.components.ResumeCard} />
        <app.Component of={attuneContract.components.Suggestion} />
        <app.Component of={attuneContract.components.Pinned} />
        <BoardView />
      </AttuneProvider>
    ),
    client: ({ params }) => <p>client {params.id}</p>,
  },
  nav: [{ label: "Home", to: appContract.pages.home }],
});

afterEach(() => {
  unmountWeb();
  vi.useRealTimers();
});

function setup() {
  const clock = Date.parse(`${TODAY}T08:00:00Z`);
  const t = createTestHost([appServer, createAttuneServer({ knobs: [appContract], now: () => clock })]);
  t.unlock(1);
  const attune = t.host.client(attuneContract);
  const me = t.as(1, 1);
  const days = (n: number) => Array.from({ length: n }, (_, i) => addDays(TODAY, -i));
  const record = (
    counts: Parameters<typeof attune.commands.record>[1]["counts"],
    places: { href: string; contractId: string; page: string; at: string }[] = [],
  ) => attune.commands.record(me, { counts, places, nav: ["/home"], today: TODAY });
  const busy = days(42).map((day) => ({ day, part: 2, kind: "command" as const, ref: "tasks.add", count: 1 }));
  const mondays = Array.from({ length: 5 }, (_, i) => addDays(TODAY, -7 * i));
  const client = { href: "/clients/4", contractId: "app", page: "client" };
  const routine = () => record([...busy, ...mondays.map((day) => ({ day, part: 1, kind: "page" as const, place: client, count: 1 }))]);
  return { ...t, attune, me, record, routine, client, days };
}

describe("attune web", () => {
  it("shows a suggestion with its reason, pins it, and picks up where the person left off", async () => {
    const t = setup();
    await t.routine();
    await t.record([], [{ ...t.client, at: "2026-12-01T18:00:00.000Z" }]);
    mountWeb(t, { serve: [attuneContract, appContract], modules: [appWeb, attuneWeb], path: "/home" });

    await until(() => button("Pin it"));
    // A place's label loads on its own (the app's label query); until then it reads as the module's nav label.
    await until(() => expect(document.body.textContent).toContain("Pin Client 4 here?"));
    expect(document.body.textContent).toContain("You've opened it Monday mornings in 5 of the last 6 weeks.");
    await until(() => expect(document.querySelector('[aria-label="Pick up where you left off"]')?.textContent).toContain("Client 4"));

    await click(button("Pin it"));
    const pinned = await until(() => document.querySelector('[aria-label="Pinned"]') ?? Promise.reject(new Error("no pins yet")));
    expect(pinned.textContent).toContain("Client 4");
    expect(document.body.textContent).not.toContain("Pin Client 4 here?");
    await click(button("Unpin Client 4"));
    await until(() => (document.querySelector('[aria-label="Pinned"]') ? Promise.reject(new Error("still pinned")) : true));
  });

  it("learns from what the browser opens, and gives modules their knob values", async () => {
    // The browser part reports its own day (`new Date()`): it has to be the server's, or its visit to /home falls
    // outside the window. Only here: elsewhere that visit would join the Monday-morning routine the tests set up.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(`${TODAY}T08:00:00Z`) });
    const t = setup();
    // The person kept choosing the list view; accepted, it's the board's default for them.
    await t.record([0, 2, 4].map((n) => ({ day: addDays(TODAY, -n - 7), part: 2, kind: "choice" as const, ref: "app.view=list", count: 1 })));
    await t.record(t.days(10).map((day) => ({ day, part: 2, kind: "command" as const, ref: "tasks.add", count: 1 })));
    const [open] = (await t.attune.queries.state(t.me, {})).open;
    expect(open?.target).toEqual({ kind: "knob", contractId: "app", key: "view", value: "list" });
    mountWeb(t, { serve: [attuneContract, appContract], modules: [appWeb, attuneWeb], path: "/home" });
    await until(() => button("Set it"));
    expect(document.body.textContent).toContain("Board opens on: List, from now on?");
    expect(document.body.textContent).toContain("board view: board");
    await click(button("Set it"));
    await until(() => (document.body.textContent?.includes("board view: list") ? true : Promise.reject(new Error("not yet"))));

    // The visit to /home was reported (page names only), within the flush interval.
    await until(async () => {
      const learned = await t.attune.queries.learned(t.me, {});
      if (!learned.places.some((p) => p.href === "/home")) throw new Error("not reported yet");
    });
  });

  it("shows what it learned, undoes changes, pauses and forgets", async () => {
    const t = setup();
    await t.attune.commands.pin(t.me, { place: t.client });
    await t.routine();
    const web = mountWeb(t, { serve: [attuneContract, appContract], modules: [appWeb, attuneWeb], path: "/attune" });
    await until(() => button("Undo"));
    expect(document.body.textContent).toContain("Nothing changes until you say yes");
    await until(() => expect(document.querySelector('[aria-label="Changes in place"]')?.textContent).toContain("Client 4"));
    expect(document.querySelector('[aria-label="What it noticed"]')?.textContent).toContain("42 days you used the app");

    await click(button("Undo"));
    await until(() => (document.body.textContent?.includes("No changes yet.") ? true : Promise.reject(new Error("not yet"))));
    await click(button("Pause learning"));
    await until(() => button("Resume learning"));
    expect((await t.attune.queries.state(t.me, {})).paused).toBe(true);

    // No ConfirmProvider here: useConfirm falls back to the browser's dialog.
    (window as unknown as { confirm: () => boolean }).confirm = () => true;
    await click(button("Forget everything"));
    await until(() => (document.body.textContent?.includes("Forgotten.") ? true : Promise.reject(new Error("not yet"))));
    expect((await t.attune.queries.learned(t.me, {})).items).toEqual([]);
    web.history.push("/home");
  });
});
