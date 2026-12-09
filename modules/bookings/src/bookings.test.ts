import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { bookingsContract } from "./contract.js";
import { createBookingsServer, peak } from "./server.js";

// Users 1 and 2 manage; 3 and 4 are staff. Clients 4 and 5 exist; user 4 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => !action.startsWith("bookings:manage") || caller.userId <= 2;
const events: { name: string; bookingId: number; extra?: unknown }[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [bookingsContract],
  setup: (ctx) => {
    ctx.on(bookingsContract, "booked", (_c, p) => void events.push({ name: "booked", bookingId: p.bookingId, extra: p.occurrences }));
    ctx.on(bookingsContract, "cancelled", (_c, p) => void events.push({ name: "cancelled", bookingId: p.bookingId }));
    ctx.on(bookingsContract, "confirmed", (_c, p) => void events.push({ name: "confirmed", bookingId: p.bookingId }));
  },
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

// Monday 30 November 2026, 08:10 in Prague.
const NOW = Date.UTC(2026, 10, 30, 7, 10);
function setup() {
  events.length = 0;
  const t = createTestHost(
    [
      createBookingsServer({
        now: () => NOW,
        timeZone: "Europe/Prague",
        access: { client: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 4 && ref.id === "5") },
      }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  const bookings = t.host.client(bookingsContract);
  return { ...t, bookings };
}
const weekdays = { from: "08:00", to: "20:00", days: [0, 1, 2, 3, 4] };

describe("peak", () => {
  it("counts the most bookings at once inside a window, back to back not overlapping", () => {
    expect(peak([], 0, 60)).toBe(0);
    expect(
      peak(
        [
          [0, 60],
          [60, 120],
        ],
        0,
        120,
      ),
    ).toBe(1);
    expect(
      peak(
        [
          [0, 60],
          [30, 90],
          [80, 100],
        ],
        0,
        120,
      ),
    ).toBe(2);
    expect(
      peak(
        [
          [0, 60],
          [30, 90],
        ],
        60,
        120,
      ),
    ).toBe(1);
  });
});

describe("bookings", () => {
  it("books within capacity and opening hours, never in the past", async () => {
    const { bookings, as } = setup();
    await expect(bookings.commands.saveResource(as(3, 1), { name: "Hall" })).rejects.toThrow(/manageResources/);
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall", kind: "room", capacity: 2, open: weekdays });
    const slot = { resourceId: hall.id, date: "2026-12-01", time: "10:00", durationMinutes: 60 };

    const a = await bookings.commands.book(as(3, 1), { ...slot, title: "Puppy class" });
    expect(a.bookings[0]).toMatchObject({ status: "confirmed", bookedBy: 3, startsAt: Date.UTC(2026, 11, 1, 9, 0), endsAt: Date.UTC(2026, 11, 1, 10, 0) });
    await bookings.commands.book(as(4, 1), { ...slot, time: "10:30", title: "Agility" });
    // Two run at 10:30–11:00: a third overlapping it doesn't fit, one after 11:00 does.
    expect(await bookings.commands.book(as(4, 1), { ...slot, time: "10:45", durationMinutes: 30, title: "No" })).toEqual({
      bookings: [],
      skipped: [{ date: "2026-12-01", reason: "full" }],
    });
    expect((await bookings.commands.book(as(4, 1), { ...slot, time: "11:00", title: "Yes" })).bookings).toHaveLength(1);

    expect((await bookings.commands.book(as(3, 1), { ...slot, time: "19:30", title: "Late" })).skipped).toEqual([{ date: "2026-12-01", reason: "closed" }]);
    expect((await bookings.commands.book(as(3, 1), { ...slot, date: "2026-12-05", title: "Saturday" })).skipped[0]!.reason).toBe("closed");
    expect((await bookings.commands.book(as(3, 1), { ...slot, date: "2026-11-30", time: "07:30", title: "Gone" })).skipped[0]!.reason).toBe("closed");
    expect(
      (await bookings.commands.book(as(3, 1), { ...slot, date: "2026-11-30", time: "08:00", durationMinutes: 30, title: "Gone" })).skipped[0]!.reason,
    ).toBe("past");

    expect(events.map((e) => e.name)).toEqual(["booked", "booked", "booked"]);
    // Another org sees neither the resource nor the bookings.
    expect(await bookings.queries.resources(as(1, 2), {})).toEqual([]);
    await expect(bookings.commands.book(as(1, 2), { ...slot, title: "x" })).rejects.toThrow(/no such resource/);
  });

  it("repeats weekly, skipping what doesn't fit, and cancels a series from one date on", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall", open: weekdays });
    await bookings.commands.book(as(4, 1), { resourceId: hall.id, date: "2026-12-15", time: "17:00", durationMinutes: 60, title: "Seminar" });
    const course = await bookings.commands.book(as(3, 1), {
      resourceId: hall.id,
      date: "2026-12-01",
      time: "17:00",
      durationMinutes: 60,
      title: "Agility A",
      repeat: { everyWeeks: 1, until: "2026-12-29" },
    });
    expect(course.bookings.map((b) => b.date)).toEqual(["2026-12-01", "2026-12-08", "2026-12-22", "2026-12-29"]);
    expect(course.skipped).toEqual([{ date: "2026-12-15", reason: "full" }]);
    // Pickers and search show the series once, at its next occurrence.
    expect((await bookings.queries.lookup(as(3, 1), { type: "booking", query: "agility" })).map((r) => r.ref)).toEqual([`booking:${course.bookings[0]!.id}`]);
    const seriesId = course.bookings[0]!.id;
    expect(course.bookings.every((b) => b.seriesId === seriesId)).toBe(true);
    expect(events.at(-1)).toEqual({ name: "booked", bookingId: seriesId, extra: 4 });

    expect(await bookings.commands.cancel(as(3, 1), { id: course.bookings[2]!.id, following: true })).toEqual({ cancelled: 2, confirmed: [] });
    const { bookings: left } = await bookings.queries.schedule(as(3, 1), { from: "2026-12-01", to: "2026-12-31" });
    expect(left.map((b) => [b.date, b.title])).toEqual([
      ["2026-12-01", "Agility A"],
      ["2026-12-08", "Agility A"],
      ["2026-12-15", "Seminar"],
    ]);
    const all = await bookings.queries.schedule(as(3, 1), { from: "2026-12-01", to: "2026-12-31", includeCancelled: true });
    expect(all.bookings.filter((b) => b.status === "cancelled")).toHaveLength(2);
    await expect(bookings.queries.schedule(as(3, 1), { from: "2026-01-01", to: "2026-12-31" })).rejects.toThrow(/62 days/);
  });

  it("puts a full slot on the waitlist and confirms it when a place frees up", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall", open: weekdays });
    const slot = { resourceId: hall.id, date: "2026-12-02", time: "09:00", durationMinutes: 60 };
    const first = (await bookings.commands.book(as(3, 1), { ...slot, title: "First" })).bookings[0]!;
    const second = (await bookings.commands.book(as(4, 1), { ...slot, title: "Second", waitlist: true })).bookings[0]!;
    const third = (await bookings.commands.book(as(1, 1), { ...slot, title: "Third", waitlist: true })).bookings[0]!;
    expect([second.status, third.status]).toEqual(["waitlisted", "waitlisted"]);

    // Someone not on it can't cancel it; the one who made it can, and the first in line gets the place.
    await expect(bookings.commands.cancel(as(4, 1), { id: first.id })).rejects.toThrow(/only who made/);
    expect(await bookings.commands.cancel(as(3, 1), { id: first.id })).toEqual({ cancelled: 1, confirmed: [second.id] });
    expect(events.filter((e) => e.name === "confirmed").map((e) => e.bookingId)).toEqual([second.id]);

    // Moving a confirmed booking away frees its old place too; more capacity frees the rest.
    await bookings.commands.update(as(4, 1), { id: second.id, time: "11:00" });
    let day = (await bookings.queries.schedule(as(1, 1), { from: "2026-12-02", to: "2026-12-02" })).bookings;
    expect(day.map((b) => [b.title, b.time, b.status])).toEqual([
      ["Third", "09:00", "confirmed"],
      ["Second", "11:00", "confirmed"],
    ]);
    const fourth = (await bookings.commands.book(as(3, 1), { ...slot, title: "Fourth", waitlist: true })).bookings[0]!;
    await expect(bookings.commands.update(as(3, 1), { id: fourth.id, title: "Still waiting" })).resolves.toMatchObject({ status: "waitlisted" });
    await expect(bookings.commands.update(as(1, 1), { id: third.id, time: "11:00" })).rejects.toThrow(/full/);
    await bookings.commands.saveResource(as(1, 1), { id: hall.id, name: "Hall", capacity: 2 });
    day = (await bookings.queries.schedule(as(1, 1), { from: "2026-12-02", to: "2026-12-02" })).bookings;
    expect(day.find((b) => b.id === fourth.id)!.status).toBe("confirmed");
  });

  it("lets a manager change anyone's booking, people on it change it too, and shows people's clashes", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall" });
    const field = await bookings.commands.saveResource(as(1, 1), { name: "Field" });
    const a = (
      await bookings.commands.book(as(3, 1), { resourceId: hall.id, date: "2026-12-03", time: "10:00", durationMinutes: 90, title: "A", people: [3, 4] })
    ).bookings[0]!;
    const b = (
      await bookings.commands.book(as(1, 1), { resourceId: field.id, date: "2026-12-03", time: "11:00", durationMinutes: 60, title: "B", people: [4] })
    ).bookings[0]!;
    await expect(bookings.commands.update(as(4, 1), { id: a.id, title: "A (Tereza and Petr)" })).resolves.toMatchObject({ title: "A (Tereza and Petr)" });
    await expect(bookings.commands.update(as(3, 1), { id: b.id, title: "Mine now" })).rejects.toThrow(/only who made/);
    await expect(bookings.commands.update(as(2, 1), { id: b.id, title: "Managed" })).resolves.toMatchObject({ title: "Managed" });

    const { clashes } = await bookings.queries.schedule(as(1, 1), { from: "2026-12-03", to: "2026-12-03", resourceIds: [hall.id] });
    expect(clashes).toEqual([{ bookingId: a.id, withId: b.id, personId: 4 }]);
    expect((await bookings.queries.mine(as(4, 1), {})).map((x) => x.id)).toEqual([a.id, b.id]);
    expect((await bookings.queries.mine(as(3, 1), {})).map((x) => x.id)).toEqual([a.id]);
  });

  it("books about records the caller may see, and shows others' only as busy time", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall" });
    const slot = { resourceId: hall.id, date: "2026-12-04", durationMinutes: 60 };
    await expect(bookings.commands.book(as(4, 1), { ...slot, time: "09:00", title: "x", about: "client:5" })).rejects.toThrow(/no such record/);
    await expect(bookings.commands.book(as(3, 1), { ...slot, time: "09:00", title: "x", about: "invoice:1" })).rejects.toThrow(/no such record/);
    await bookings.commands.book(as(3, 1), { ...slot, time: "09:00", title: "Private lesson, Eva", notes: "Bring treats", about: "client:5" });
    await bookings.commands.book(as(3, 1), { ...slot, time: "10:00", title: "Private lesson, Anna", about: "client:4" });

    const seen = (await bookings.queries.schedule(as(4, 1), { from: "2026-12-04", to: "2026-12-04" })).bookings;
    expect(seen.map((b) => [b.time, b.title, b.about, b.notes])).toEqual([
      ["09:00", "", null, ""],
      ["10:00", "Private lesson, Anna", "client:4", ""],
    ]);
    expect((await bookings.queries.about(as(3, 1), { about: "client:5" })).map((b) => b.title)).toEqual(["Private lesson, Eva"]);
    await expect(bookings.queries.about(as(4, 1), { about: "client:5" })).rejects.toThrow(/no such record/);
  });

  it("finds free start times by capacity, hours and the clock", async () => {
    const { bookings, as } = setup();
    const room = await bookings.commands.saveResource(as(1, 1), { name: "Room", open: { from: "09:00", to: "12:00", days: [0, 1] } });
    await bookings.commands.book(as(3, 1), { resourceId: room.id, date: "2026-12-01", time: "10:00", durationMinutes: 60, title: "Taken" });
    expect(await bookings.queries.free(as(3, 1), { resourceId: room.id, from: "2026-11-30", to: "2026-12-02", durationMinutes: 60 })).toEqual([
      // Today it's 08:10, so everything from 09:00; tomorrow around 10:00–11:00; Wednesday closed.
      { date: "2026-11-30", times: ["09:00", "09:30", "10:00", "10:30", "11:00"] },
      { date: "2026-12-01", times: ["09:00", "11:00"] },
      { date: "2026-12-02", times: [] },
    ]);
  });
});

describe("bookings as a source", () => {
  it("names records for pickers, tells the assistant and the portal, and runs rules' actions", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Big hall", kind: "room" });
    const lesson = (
      await bookings.commands.book(as(3, 1), {
        resourceId: hall.id,
        date: "2026-12-01",
        time: "16:00",
        durationMinutes: 45,
        title: "Lesson",
        about: "client:4",
      })
    ).bookings[0]!;

    expect(await bookings.queries.lookup(as(3, 1), { query: "hall" })).toEqual([
      { ref: `resource:${hall.id}`, typeLabel: "Resource", label: "Big hall", hint: "room" },
    ]);
    expect(await bookings.queries.lookup(as(3, 1), { refs: [`booking:${lesson.id}`], language: "cs" })).toEqual([
      { ref: `booking:${lesson.id}`, typeLabel: "Rezervace", label: "Lesson", hint: "Big hall · 2026-12-01 16:00" },
    ]);

    const [about] = await bookings.queries.context(as(3, 1), { refs: ["client:4"], language: "en" });
    expect(about).toMatchObject({ ref: "client:4", title: "Bookings", text: "2026-12-01 16:00–16:45 Big hall: Lesson" });
    const [resource] = await bookings.queries.context(as(3, 1), { refs: [`resource:${hall.id}`], language: "en" });
    expect(resource!.facts).toEqual({ kind: "room", capacity: 1, open: "00:00–23:59" });

    expect(await bookings.queries.portal(as(1, 1), { subject: "client:4", language: "cs" })).toEqual([
      {
        id: String(lesson.id),
        section: "bookings",
        sectionLabel: "Vaše termíny",
        title: "2026-12-01 16:00 · Lesson",
        body: "Big hall, 45 min",
        date: new Date(Date.UTC(2026, 11, 1, 15, 0)).toISOString(),
      },
    ]);

    const catalog = await bookings.queries.automation(as(1, 1), { language: "en" });
    expect(catalog.triggers.map((t) => [t.key, t.kind])).toEqual([
      ["booked", "event"],
      ["cancelled", "event"],
      ["confirmed", "event"],
      ["day", "date"],
    ]);
    expect(await bookings.queries.automationDue(as(1, 1), { trigger: "day", dates: ["2026-12-01"] })).toMatchObject([
      { bookingId: lesson.id, date: "2026-12-01" },
    ]);

    const { result } = await bookings.commands.automate(as(1, 1), {
      action: "book",
      params: { resource: hall.id, inDays: 1, time: "16:00", minutes: 30, title: "Follow-up" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    // 16:00 tomorrow is taken: a rule's booking waits for a place instead of failing.
    expect(result).toMatchObject({ status: "waitlisted" });
    await bookings.commands.automate(as(1, 1), { action: "cancel", params: { booking: `booking:${lesson.id}` }, payload: {}, language: "en", ruleId: 1 });
    const day = (await bookings.queries.schedule(as(1, 1), { from: "2026-12-01", to: "2026-12-01" })).bookings;
    expect(day.map((b) => [b.title, b.status])).toEqual([["Follow-up", "confirmed"]]);
  });

  it("exports and erases what's about a client or a person", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall" });
    await bookings.commands.book(as(3, 1), {
      resourceId: hall.id,
      date: "2026-12-01",
      time: "09:00",
      durationMinutes: 60,
      title: "Lesson",
      about: "client:4",
      people: [3],
    });
    expect((await privacy!.run("export", as(1), "client", 4))[0]).toMatchObject({ module: "bookings", result: { bookings: [{ title: "Lesson" }] } });
    expect(await privacy!.run("export", as(1), "user", 3)).toEqual([{ module: "bookings", result: { bookingsMade: 1, bookingsOn: 1 } }]);
    expect(await privacy!.run("erase", as(1), "user", 3)).toEqual([{ module: "bookings", result: { anonymized: 2 } }]);
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "bookings", result: { removed: 1 } }]);
    expect(await privacy!.run("export", as(1), "client", 4)).toEqual([]);
  });
});

describe("bookings metrics", () => {
  it("counts bookings and booked hours by day, and the waitlist", async () => {
    const { bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Hall", capacity: 1, open: weekdays });
    const slot = { resourceId: hall.id, date: "2026-12-01", time: "10:00", durationMinutes: 90, title: "Class" };
    await bookings.commands.book(as(3, 1), slot);
    await bookings.commands.book(as(3, 1), { ...slot, date: "2026-12-02" });
    await bookings.commands.book(as(4, 1), { ...slot, waitlist: true });
    const period = { from: "2026-11-30", to: "2026-12-02" };
    expect(await bookings.queries.measure(as(3, 1), { metric: "bookings", ...period, by: "day" })).toEqual({
      total: 2,
      series: [
        { key: "2026-11-30", value: 0 },
        { key: "2026-12-01", value: 1 },
        { key: "2026-12-02", value: 1 },
      ],
    });
    expect((await bookings.queries.measure(as(3, 1), { metric: "hours", ...period })).total).toBe(3);
    expect((await bookings.queries.measure(as(3, 1), { metric: "waitlist", ...period })).total).toBe(1);
  });
});
