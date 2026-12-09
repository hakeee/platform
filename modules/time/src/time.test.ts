import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { timeContract } from "./contract.js";
import { createTimeServer, dayIn } from "./server.js";

// User 1 manages everyone's time; user 4 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => action !== "time:manageAll" || caller.userId === 1;
const logged: string[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [timeContract],
  setup: (ctx) => void ctx.on(timeContract, "logged", (_c, p) => void logged.push(`${p.userId} ${p.minutes} ${p.about ?? "-"}`)),
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  logged.length = 0;
  let clock = Date.UTC(2026, 11, 7, 22, 30); // 23:30 in Prague
  const t = createTestHost(
    [
      createTimeServer({
        now: () => clock,
        timeZone: "Europe/Prague",
        access: { client: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 4 && ref.id === "5") },
        personName: (id) => ({ 3: "Petra", 4: "Jan" })[id] ?? `#${id}`,
      }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  return { ...t, time: t.host.client(timeContract), tick: (ms: number) => (clock += ms) };
}
const week = { from: "2026-12-07", to: "2026-12-13" };

describe("time", () => {
  it("logs people's own time, on records they may see, and lets only them or managers change it", async () => {
    const { time, as } = setup();
    const a = await time.commands.log(as(3, 1), { date: "2026-12-07", minutes: 90, about: "client:4", note: "Lesson", billable: true });
    expect(a).toMatchObject({ userId: 3, minutes: 90, about: "client:4", billable: true });
    await time.commands.log(as(4, 1), { date: "2026-12-08", minutes: 30, about: "client:4" });
    await expect(time.commands.log(as(4, 1), { date: "2026-12-08", minutes: 30, about: "client:5" })).rejects.toThrow(/no such record/);
    await expect(time.commands.log(as(4, 1), { date: "2026-12-08", minutes: 30, about: "dog:1" })).rejects.toThrow(/no such record/);
    await expect(time.commands.log(as(4, 1), { date: "2026-12-08", minutes: 30, userId: 3 })).rejects.toThrow(/manageAll/);
    await time.commands.log(as(1, 1), { date: "2026-12-09", minutes: 45, userId: 3 });

    expect((await time.queries.entries(as(3, 1), week)).map((e) => e.minutes)).toEqual([90, 45]);
    await expect(time.queries.entries(as(4, 1), { ...week, userId: 3 })).rejects.toThrow(/manageAll/);
    expect((await time.queries.entries(as(1, 1), { ...week, userId: 3 })).length).toBe(2);
    // Everyone's on a record they may see.
    expect((await time.queries.entries(as(4, 1), { ...week, about: "client:4" })).map((e) => e.userId)).toEqual([3, 4]);
    expect(await time.queries.entries(as(3, 2), week)).toEqual([]);

    await expect(time.commands.update(as(4, 1), { id: a.id, minutes: 60 })).rejects.toThrow(/no such entry/);
    expect((await time.commands.update(as(3, 1), { id: a.id, minutes: 60, note: " Lesson 1 " })).note).toBe("Lesson 1");
    expect(await time.commands.remove(as(1, 1), { id: a.id })).toEqual({ removed: true });
    await expect(time.queries.entries(as(3, 1), { from: "2026-01-01", to: "2027-06-01" })).rejects.toThrow(/366/);
    expect(logged).toEqual(["3 90 client:4", "4 30 client:4", "3 45 -"]);
  });

  it("runs one timer per person and stops it into an entry on the day it started", async () => {
    const { time, as, tick } = setup();
    expect(await time.queries.timer(as(3, 1), {})).toBeNull();
    await time.commands.start(as(3, 1), { about: "client:4", note: "Prep" });
    expect(await time.queries.timer(as(3, 1), {})).toMatchObject({ about: "client:4", note: "Prep" });
    tick(50 * 60_000 + 20_000);
    // Starting another stops the first.
    await time.commands.start(as(3, 1), {});
    const [first] = await time.queries.entries(as(3, 1), week);
    expect(first).toMatchObject({ date: "2026-12-07", minutes: 50, about: "client:4", note: "Prep" });
    expect(dayIn(Date.UTC(2026, 11, 7, 23, 30), "Europe/Prague")).toBe("2026-12-08");
    tick(10_000);
    expect(await time.commands.stop(as(3, 1), {})).toBeNull(); // under 30 seconds: nothing
    expect(await time.queries.timer(as(3, 1), {})).toBeNull();
    await expect(time.commands.start(as(4, 1), { about: "client:5" })).rejects.toThrow(/no such record/);
  });

  it("totals by person, record and day, and writes the CSV", async () => {
    const { time, as } = setup();
    await time.commands.log(as(3, 1), { date: "2026-12-07", minutes: 90, about: "client:4", billable: true });
    await time.commands.log(as(3, 1), { date: "2026-12-08", minutes: 30, note: "=cmd()" });
    await time.commands.log(as(4, 1), { date: "2026-12-08", minutes: 60, about: "client:4" });
    expect(await time.queries.report(as(1, 1), { ...week, by: "person" })).toEqual([
      { key: "3", minutes: 120, billable: 90, entries: 2 },
      { key: "4", minutes: 60, billable: 0, entries: 1 },
    ]);
    expect(await time.queries.report(as(3, 1), { ...week, by: "person" })).toEqual([{ key: "3", minutes: 120, billable: 90, entries: 2 }]);
    expect(await time.queries.report(as(1, 1), { ...week, by: "about" })).toEqual([
      { key: "client:4", minutes: 150, billable: 90, entries: 2 },
      { key: "", minutes: 30, billable: 0, entries: 1 },
    ]);
    expect((await time.queries.report(as(1, 1), { ...week, by: "day" })).map((r) => [r.key, r.minutes])).toEqual([
      ["2026-12-07", 90],
      ["2026-12-08", 90],
    ]);
    expect(await time.queries.measure(as(1, 1), { metric: "hours", ...week, by: "week" })).toEqual({ total: 3, series: [{ key: "2026-12-07", value: 3 }] });
    expect((await time.queries.measure(as(3, 1), { metric: "hours", ...week })).total).toBe(2);
    expect((await time.queries.measure(as(1, 1), { metric: "billable", ...week })).total).toBe(1.5);
    const { filename, text } = await time.queries.csv(as(1, 1), week);
    expect(filename).toBe("time-2026-12-07-2026-12-13.csv");
    expect(text.replace("﻿", "").split("\r\n")).toEqual([
      "Date,Person,Minutes,Hours,Record,Note,Billable",
      "2026-12-07,Petra,90,1.5,client:4,,yes",
      "2026-12-08,Petra,30,0.5,,'=cmd(),no",
      "2026-12-08,Jan,60,1,client:4,,no",
      "",
    ]);
  });
});

describe("time as a source", () => {
  it("logs from rules, tells the assistant, and handles privacy", async () => {
    const { time, as } = setup();
    const { result } = await time.commands.automate(as(1, 1), {
      action: "log",
      params: { person: 3, minutes: 60, about: "client:4", note: "Course", billable: true },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    expect(result).toMatchObject({ entryId: expect.any(Number) });
    const [context] = await time.queries.context(as(3, 1), { refs: ["client:4", "client:5"], language: "en" });
    expect(context).toMatchObject({ ref: "client:4", facts: { hours: 1, "billable hours": 1 }, text: "2026-12-07: 60 min (Course)" });
    expect(await time.queries.context(as(4, 1), { refs: ["client:5"], language: "en" })).toEqual([]);

    expect(await privacy!.run("export", as(1), "client", 4)).toMatchObject([{ module: "time", result: { timeSpent: [{ minutes: 60, note: "Course" }] } }]);
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "time", result: { anonymized: 1 } }]);
    expect((await time.queries.entries(as(3, 1), week))[0]).toMatchObject({ about: null, note: "", minutes: 60 });
    expect(await privacy!.run("erase", as(1), "user", 3)).toEqual([{ module: "time", result: { removed: 1 } }]);
  });
});
