import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { calendarContract } from "./contract.js";
import { buildCalendar, fold } from "./ics.js";
import { createCalendarServer } from "./server.js";

let disabled = new Set<number>();

async function setup() {
  const t = createTestHost([
    createCalendarServer({
      timeZoneOf: () => "Europe/Prague",
      ownerActive: (id) => !disabled.has(id),
      kinds: {
        mine: {
          label: "My schedule",
          name: (owner) => `Schedule of user ${owner.userId}`,
          events: (owner) => [
            { uid: `s1-${owner.userId}@test`, date: "2026-12-01", time: "18:00", durationMinutes: 60, summary: "Agility, group A", location: "Hall 1" },
          ],
        },
        course: { label: "One course", needsParam: true, allowed: (_o, param) => param === "7", name: (_o, p) => `Course ${p}`, events: () => [] },
      },
    }),
  ]);
  const app = Fastify();
  await app.register(t.host.publicRoutes, { prefix: "/p" });
  return { ...t, app, calendar: t.host.client(calendarContract) };
}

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

describe("calendar feeds", () => {
  it("serves a feed by its secret token, as its owner, and stops when revoked", async () => {
    disabled = new Set();
    const { calendar, as, app, sqlite } = await setup();
    const { feed, path } = await calendar.commands.create(as(2, 1), { kind: "mine" });
    expect(feed.label).toBe("Schedule of user 2");
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM calendar_feed").all())).not.toContain(path.slice(10, 30));

    const res = await app.inject(`/p${path}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.body).toContain("X-WR-CALNAME:Schedule of user 2");
    expect(res.body).toContain("LOCATION:Hall 1");
    expect((await calendar.queries.mine(as(2, 1), {}))[0]?.lastUsedAt).not.toBeNull();
    expect(await calendar.queries.mine(as(2, 2), {})).toEqual([]);

    disabled.add(2);
    expect((await app.inject(`/p${path}`)).statusCode).toBe(404);
    disabled.delete(2);
    expect(await calendar.commands.revoke(as(3, 1), { id: feed.id })).toEqual({ revoked: false });
    expect(await calendar.commands.revoke(as(2, 1), { id: feed.id })).toEqual({ revoked: true });
    expect((await app.inject(`/p${path}`)).statusCode).toBe(404);
    expect((await app.inject("/p/calendar/not-a-token.ics")).statusCode).toBe(404);
  });

  it("checks the kind's rule when creating a feed", async () => {
    const { calendar, as } = await setup();
    await expect(calendar.commands.create(as(2, 1), { kind: "course" })).rejects.toThrow(/needs a choice/);
    await expect(calendar.commands.create(as(2, 1), { kind: "course", param: "8" })).rejects.toThrow(/not found/);
    expect((await calendar.commands.create(as(2, 1), { kind: "course", param: "7" })).feed.label).toBe("Course 7");
    await expect(calendar.commands.create(as(2, 1), { kind: "nope" })).rejects.toThrow(/unknown feed kind/);
  });
});
