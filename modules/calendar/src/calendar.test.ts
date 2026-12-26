import { createTestHost } from "@hakeee/testing";
import Database from "better-sqlite3";
import Fastify from "fastify";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calendarContract } from "./contract.js";
import { buildCalendar, fold } from "./ics.js";
import { createCalendarServer } from "./server.js";

let disabled = new Set<number>();
let members = new Set<number>();
let courses = ["7", "9"];

const SESSIONS = [
  { id: 1, who: 2, course: "7", date: "2026-12-01", summary: "Agility" },
  { id: 2, who: 3, course: "7", date: "2026-12-02", summary: "Agility with 3" },
  { id: 3, who: 2, course: "9", date: "2026-12-03", summary: "Puppies; group B" },
];

async function setup() {
  disabled = new Set();
  members = new Set([2, 3]);
  courses = ["7", "9"];
  const t = createTestHost([
    createCalendarServer({
      timeZoneOf: () => "Europe/Prague",
      now: () => Date.UTC(2026, 11, 2),
      ownerActive: (id) => !disabled.has(id),
      allowed: (owner) => members.has(owner.userId),
      sources: {
        sessions: {
          label: { en: "Sessions", cs: "Hodiny" },
          fields: {
            who: { label: "Who", all: "Everyone", initial: ["me"], choices: () => [{ value: "me", label: { en: "Me", cs: "Já" } }] },
            course: { label: "Course", all: "All courses", choices: () => courses.map((c) => ({ value: c, label: `Course ${c}`, archived: c === "9" })) },
          },
          details: { trainer: { label: { en: "Trainer", cs: "Trenér" }, initial: true }, notes: { label: "Notes" } },
          events: (owner, picks, _orgId, details) =>
            SESSIONS.filter((s) => (!picks.who || s.who === owner.userId) && (!picks.course || picks.course.includes(s.course))).map((s) => ({
              uid: `s${s.id}@test`,
              date: s.date,
              time: "18:00",
              durationMinutes: 60,
              summary: s.summary,
              location: "Hall 1",
              description: [details.has("trainer") && `Trainer: ${s.who}`, details.has("notes") && "Bring treats"].filter(Boolean).join("\n"),
              url: `https://app.example/s?key=${s.id}`,
            })),
        },
        holidays: { label: "Holidays", events: () => [{ uid: "h1@test", date: "2026-12-24", allDay: true, summary: "Closed" }] },
      },
    }),
  ]);
  const app = Fastify();
  await app.register(t.host.publicRoutes, { prefix: "/p" });
  const events = async (path: string) => [...(await app.inject(`/p${path}`)).body.matchAll(/^UID:(\w+)@/gm)].map((m) => m[1]).sort();
  return { ...t, app, events, calendar: t.host.client(calendarContract) };
}
const sessions = (picks: Record<string, string[]> = {}) => ({ source: "sessions", picks });

describe("ics", () => {
  it("writes UTC times, escapes text and folds long lines", () => {
    const text = buildCalendar({
      name: "Test",
      timeZone: "Europe/Prague",
      now: Date.UTC(2026, 10, 30),
      events: [{ uid: "a", date: "2026-12-01", time: "18:00", durationMinutes: 90, summary: "Agility; beginners, group A", cancelled: true }],
    });
    expect(text).toContain("DTSTART:20261201T170000Z\r\nDTEND:20261201T183000Z");
    expect(text).toContain("SUMMARY:Agility\\; beginners\\, group A");
    expect(text).toContain("STATUS:CANCELLED");
    expect(
      fold("x".repeat(80))
        .split("\r\n ")
        .map((l) => l.length),
    ).toEqual([75, 5]);
  });
});

describe("calendar links", () => {
  it("serves a link by its secret token, as its owner, and stops when revoked", async () => {
    const { calendar, as, app, sqlite } = await setup();
    const { feed, path } = await calendar.commands.create(as(2, 1), { name: "Mine", parts: [sessions({ who: ["me"] })] });
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM calendar_feed").all())).not.toContain(path.slice(10, 30));

    const res = await app.inject(`/p${path}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.body).toContain("X-WR-CALNAME:Mine");
    expect(res.body).toContain("LOCATION:Hall 1");
    expect((await calendar.queries.mine(as(2, 1), {}))[0]?.lastUsedAt).not.toBeNull();
    expect(await calendar.queries.mine(as(2, 2), {})).toEqual([]);

    disabled.add(2);
    expect((await app.inject(`/p${path}`)).statusCode).toBe(404);
    disabled.delete(2);
    members.delete(2);
    expect((await app.inject(`/p${path}`)).statusCode).toBe(404);
    members.add(2);
    expect(await calendar.commands.revoke(as(3, 1), { id: feed.id })).toEqual({ revoked: false });
    expect(await calendar.commands.revoke(as(2, 1), { id: feed.id })).toEqual({ revoked: true });
    expect((await app.inject(`/p${path}`)).statusCode).toBe(404);
    expect((await app.inject("/p/calendar/not-a-token.ics")).statusCode).toBe(404);
  });

  it("narrows a part by every field, adds parts together, and has each event once", async () => {
    const { calendar, as, events } = await setup();
    const link = async (...parts: { source: string; picks: Record<string, string[]> }[]) =>
      events((await calendar.commands.create(as(2, 1), { name: "x", parts })).path);
    expect(await link(sessions())).toEqual(["s1", "s2", "s3"]);
    expect(await link(sessions({ who: [] }))).toEqual(["s1", "s2", "s3"]);
    expect(await link(sessions({ who: ["me"], course: ["7"] }))).toEqual(["s1"]);
    expect(await link(sessions({ course: ["7", "9"] }))).toEqual(["s1", "s2", "s3"]);
    expect(await link(sessions({ who: ["me"] }), sessions({ course: ["7"] }), { source: "holidays", picks: {} })).toEqual(["h1", "s1", "s2", "s3"]);
  });

  it("says what a link would have in it", async () => {
    const { calendar, as } = await setup();
    expect(await calendar.queries.preview(as(2, 1), { parts: [sessions(), { source: "holidays", picks: {} }] })).toEqual({
      count: 4,
      next: [
        { date: "2026-12-02", time: "18:00", summary: "Agility with 3", description: "Trainer: 3", url: "https://app.example/s?key=2" },
        { date: "2026-12-03", time: "18:00", summary: "Puppies; group B", description: "Trainer: 2", url: "https://app.example/s?key=3" },
        { date: "2026-12-24", time: null, summary: "Closed", description: null, url: null },
      ],
    });
    const [first] = await calendar.queries.sources(as(2, 1), { language: "cs" });
    expect(first).toMatchObject({
      source: "sessions",
      label: "Hodiny",
      fields: [{ key: "who", initial: ["me"], choices: [{ value: "me", label: "Já" }] }, {}],
    });
    expect(await calendar.queries.sources(as(4, 1), {})).toEqual([]);
  });

  it("says the details that are switched on in each event, and links to its page", async () => {
    const { calendar, as, app } = await setup();
    const text = async (details?: string[]) => {
      const { path } = await calendar.commands.create(as(2, 1), { name: "x", parts: [{ ...sessions({ course: ["9"] }), ...(details ? { details } : {}) }] });
      return (await app.inject(`/p${path}`)).body.replaceAll("\r\n ", "");
    };
    const usual = await text();
    expect(usual).toContain("URL:https://app.example/s?key=3\r\n");
    expect(usual).toContain("DESCRIPTION:Trainer: 2\\n\\nhttps://app.example/s?key=3\r\n");
    expect(await text(["trainer", "notes"])).toContain("DESCRIPTION:Trainer: 2\\nBring treats\\n\\nhttps");
    expect(await text([])).toContain("DESCRIPTION:https://app.example/s?key=3\r\n");
    await expect(text(["pay"])).rejects.toThrow(/no detail "pay"/);
    expect((await calendar.queries.sources(as(2, 1), { language: "cs" }))[0]!.details).toEqual([
      { key: "trainer", label: "Trenér", initial: true },
      { key: "notes", label: "Notes", initial: false },
    ]);
  });

  it("refuses what isn't offered, to anyone who isn't allowed too", async () => {
    const { calendar, as } = await setup();
    const create = (user: number, part: { source: string; picks: Record<string, string[]> }) =>
      calendar.commands.create(as(user, 1), { name: "x", parts: [part] });
    await expect(create(2, sessions({ course: ["8"] }))).rejects.toThrow(/not found/);
    await expect(create(2, sessions({ room: ["1"] }))).rejects.toThrow(/no "room"/);
    await expect(create(2, { source: "constructor", picks: {} })).rejects.toThrow(/unknown calendar source/);
    await expect(create(4, sessions())).rejects.toThrow(/not found/);
  });

  it("changes what's in a link without a new address, or the address without changing what's in it", async () => {
    const { calendar, as, events } = await setup();
    const { feed, path } = await calendar.commands.create(as(2, 1), { name: "x", parts: [sessions({ who: ["me"] })] });
    const { id } = feed;
    await calendar.commands.update(as(2, 1), { id, parts: [sessions({ course: ["7"] })] });
    expect(await events(path)).toEqual(["s1", "s2"]);
    expect(await calendar.commands.update(as(2, 1), { id, name: "Course 7" })).toMatchObject({ name: "Course 7", parts: [sessions({ course: ["7"] })] });
    await expect(calendar.commands.update(as(3, 1), { id, name: "theirs" })).rejects.toThrow(/no such link/);
    await expect(calendar.commands.renew(as(3, 1), { id })).rejects.toThrow(/no such link/);

    const renewed = await calendar.commands.renew(as(2, 1), { id });
    expect(await events(path)).toEqual([]);
    expect(await events(renewed.path)).toEqual(["s1", "s2"]);
  });

  it("never widens to everything when what was picked is gone", async () => {
    const { calendar, as, events } = await setup();
    const { feed, path } = await calendar.commands.create(as(2, 1), { name: "x", parts: [sessions({ course: ["7"] })] });
    courses = ["9"];
    expect(await events(path)).toEqual([]);
    // It can stay while the rest changes, but a new one can't be picked.
    await calendar.commands.update(as(2, 1), { id: feed.id, parts: [sessions({ course: ["7", "9"] })] });
    expect(await events(path)).toEqual(["s3"]);
  });

  it("carries the links of the version before over", () => {
    const sqlite = new Database(":memory:");
    const run = (file: string) =>
      sqlite.exec(
        readFileSync(
          new URL(`../migrations/${readdirSync(new URL("../migrations", import.meta.url)).find((f) => f.startsWith(file))}`, import.meta.url),
          "utf8",
        ),
      );
    run("0000");
    const insert = sqlite.prepare("INSERT INTO calendar_feed (org_id, user_id, kind, param, token_hash, created_at) VALUES (1, 2, ?, ?, ?, 0)");
    insert.run("mine", "", "a");
    insert.run("course", "7", "b");
    run("0001");
    run("0002");
    expect(sqlite.prepare("SELECT name, parts, token_hash FROM calendar_feed").all()).toEqual([
      { name: "mine", parts: '[{"source":"mine","picks":{}}]', token_hash: "a" },
      { name: "course", parts: '[{"source":"course","picks":{"param":["7"]}}]', token_hash: "b" },
    ]);
  });
});
