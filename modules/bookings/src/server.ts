import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type FieldSpec, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { addDays, daysBetween, findClashes, freeStarts, minutesOf, timeOf, todayIn, weekdayOf, zonedToUtc } from "@hakeee/schedule";
import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { ALWAYS_OPEN, bookingsContract, type Booking, type BookingFacts, type OpenHours, type Resource, type SkipReason } from "./contract.js";
import * as schema from "./schema.js";

const { bookingsResource, bookingsBooking } = schema;
type ResourceRow = typeof bookingsResource.$inferSelect;
type BookingRow = typeof bookingsBooking.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });
/** A weekly repeat makes at most this many bookings. */
const MAX_OCCURRENCES = 104;

export interface BookingsOptions extends ModuleOptions {
  /** The org's time zone, which dates and times are in. Default UTC. */
  timeZone?: string | ((orgId: number) => string);
  /**
   * Who may book about a record (`about: "client:4"`) and see what a booking about it is: usually "may this
   * caller see that record", asked of the owning module. Bookings about a type with no rule are refused,
   * and others see them only as busy time.
   */
  access?: Readonly<Record<string, RefAccess>>;
  /** Privacy: which `about` type is the client subject. Default `client`. */
  clientTarget?: string;
}

/** Wall-clock minutes of a booking: [start, end). Bookings never cross midnight (opening hours end by 23:59). */
const span = (b: { time: string; durationMinutes: number }): [number, number] => [minutesOf(b.time), minutesOf(b.time) + b.durationMinutes];

/** The most bookings running at once inside [from, to). */
export function peak(bookings: readonly (readonly [number, number])[], from: number, to: number): number {
  const points: [number, number][] = [];
  for (const [s, e] of bookings) {
    const a = Math.max(s, from);
    const b = Math.min(e, to);
    if (a < b) points.push([a, 1], [b, -1]);
  }
  // Ends before starts at the same minute: back-to-back bookings don't overlap.
  points.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let now = 0;
  let max = 0;
  for (const [, d] of points) max = Math.max(max, (now += d));
  return max;
}

export function createBookingsServer(options: BookingsOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const zoneOf = (orgId: number) => (typeof options.timeZone === "function" ? options.timeZone(orgId) : (options.timeZone ?? "UTC"));
  const clientTarget = options.clientTarget ?? "client";
  return defineServerModule({
    contract: bookingsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const self = () => (ctx.use as unknown as (c: typeof bookingsContract) => Client<typeof bookingsContract>)(bookingsContract);

      const openOf = (r: ResourceRow) => json<OpenHours>(r.open, ALWAYS_OPEN);
      const resourceDto = (r: ResourceRow): Resource => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        description: r.description,
        capacity: r.capacity,
        open: openOf(r),
        color: r.color,
        archived: r.archived,
      });
      const bookingDto = (b: BookingRow): Booking => ({
        id: b.id,
        resourceId: b.resourceId,
        seriesId: b.seriesId,
        date: b.date,
        time: b.time,
        durationMinutes: b.durationMinutes,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
        title: b.title,
        notes: b.notes,
        about: b.about,
        people: json(b.people, []),
        status: b.status,
        bookedBy: b.bookedBy,
        createdAt: iso(b.createdAt),
      });

      const allowed = async (call: Caller, about: string, mode: "read" | "write") => {
        const r = parseRef(about);
        const rule = r && options.access?.[r.type];
        return !!rule && !!r && (await rule(call, r, mode));
      };
      /** What the caller sees of a booking: one about a record they can't see is just busy time. */
      const visible = async (call: Caller, rows: readonly BookingRow[]): Promise<Booking[]> => {
        const seen = new Map<string, boolean>();
        const out: Booking[] = [];
        for (const b of rows) {
          const dto = bookingDto(b);
          if (b.about) {
            if (!seen.has(b.about)) seen.set(b.about, await allowed(call, b.about, "read"));
            if (!seen.get(b.about)) Object.assign(dto, { title: "", notes: "", about: null });
          }
          out.push(dto);
        }
        return out;
      };

      const resourceFor = (call: Caller, id: number) => {
        const r = db
          .select()
          .from(bookingsResource)
          .where(and(eq(bookingsResource.id, id), eq(bookingsResource.orgId, orgOf(call))))
          .get();
        if (!r) throw new OperationError(404, "no such resource");
        return r;
      };
      const bookingFor = (call: Caller, id: number) => {
        const b = db
          .select()
          .from(bookingsBooking)
          .where(and(eq(bookingsBooking.id, id), eq(bookingsBooking.orgId, orgOf(call))))
          .get();
        if (!b) throw new OperationError(404, "no such booking");
        return b;
      };
      const manager = (call: Caller) => ctx.can(call, "bookings:manageAll");
      const mayChange = async (call: Caller, b: BookingRow) => {
        if (b.bookedBy === call.userId || json<number[]>(b.people, []).includes(call.userId) || (await manager(call))) return;
        throw new OperationError(403, "only who made the booking, the people on it or a manager can change it");
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      const confirmedOn = (resourceId: number, date: string, except?: number) =>
        db
          .select()
          .from(bookingsBooking)
          .where(
            and(
              eq(bookingsBooking.resourceId, resourceId),
              eq(bookingsBooking.date, date),
              eq(bookingsBooking.status, "confirmed"),
              ...(except === undefined ? [] : [ne(bookingsBooking.id, except)]),
            ),
          )
          .all();
      /** Why something can't be booked then, or null when it fits. */
      const problem = (r: ResourceRow, date: string, time: string, duration: number, except?: number): SkipReason | null => {
        const open = openOf(r);
        const [s, e] = span({ time, durationMinutes: duration });
        if (!open.days.includes(weekdayOf(date)) || s < minutesOf(open.from) || e > minutesOf(open.to)) return "closed";
        if (zonedToUtc(date, time, zoneOf(r.orgId)) < now()) return "past";
        const taken = confirmedOn(r.id, date, except).map(span);
        return peak(taken, s, e) >= r.capacity ? "full" : null;
      };
      const facts = (b: BookingRow, r: ResourceRow): BookingFacts => ({
        orgId: b.orgId,
        bookingId: b.id,
        ref: `booking:${b.id}`,
        resourceId: r.id,
        resource: r.name,
        date: b.date,
        time: b.time,
        durationMinutes: b.durationMinutes,
        title: b.title,
        about: b.about,
        people: json(b.people, []),
        status: b.status,
        bookedBy: b.bookedBy,
        at: now(),
      });

      /** Confirms waitlisted bookings on these days that fit now, oldest first. */
      const promote = async (call: Caller, days: readonly { resourceId: number; date: string }[]) => {
        const confirmed: number[] = [];
        const unique = [...new Map(days.map((d) => [`${d.resourceId}:${d.date}`, d])).values()];
        for (const { resourceId, date } of unique) {
          const r = db.select().from(bookingsResource).where(eq(bookingsResource.id, resourceId)).get();
          if (!r) continue;
          const waiting = db
            .select()
            .from(bookingsBooking)
            .where(and(eq(bookingsBooking.resourceId, resourceId), eq(bookingsBooking.date, date), eq(bookingsBooking.status, "waitlisted")))
            .orderBy(asc(bookingsBooking.createdAt), asc(bookingsBooking.id))
            .all();
          for (const w of waiting) {
            if (problem(r, w.date, w.time, w.durationMinutes, w.id) !== null) continue;
            const row = db.update(bookingsBooking).set({ status: "confirmed" }).where(eq(bookingsBooking.id, w.id)).returning().get();
            confirmed.push(w.id);
            await ctx.emit(call, "confirmed", facts(row, r));
          }
        }
        return confirmed;
      };

      const BOOKING_FIELDS: FieldSpec<Caller>[] = [
        { path: "ref", label: L("The booking", "Rezervace"), kind: "ref", ref: "booking" },
        {
          path: "resourceId",
          label: L("Resource", "Zdroj"),
          kind: "number",
          ref: "resource",
          choices: (call) =>
            db
              .select()
              .from(bookingsResource)
              .where(eq(bookingsResource.orgId, orgOf(call)))
              .all()
              .map((r) => ({ value: String(r.id), label: r.name })),
        },
        { path: "resource", label: L("Resource name", "Název zdroje") },
        { path: "date", label: L("Date", "Datum"), kind: "date" },
        { path: "time", label: L("Time", "Čas") },
        { path: "durationMinutes", label: L("Length (minutes)", "Délka (minuty)"), kind: "number" },
        { path: "title", label: L("Title", "Název") },
        { path: "about", label: L("For (record)", "Pro (záznam)"), kind: "ref" },
        { path: "people", label: L("People on it", "Lidé"), kind: "people" },
        { path: "bookedBy", label: L("Booked by", "Rezervoval(a)"), kind: "person" },
      ];
      const bookingParam = { key: "booking", label: L("Booking", "Rezervace"), kind: "ref" as const, ref: "booking", required: true };
      const automation = defineAutomation<Caller>({
        contract: bookingsContract,
        triggers: {
          booked: {
            label: L("A resource is booked", "Vznikne rezervace"),
            fields: [
              ...BOOKING_FIELDS,
              {
                path: "status",
                label: L("Status", "Stav"),
                choices: [
                  { value: "confirmed", label: L("Confirmed", "Potvrzená") },
                  { value: "waitlisted", label: L("On the waitlist", "Čeká na místo") },
                ],
              },
              { path: "occurrences", label: L("How many (weekly repeats)", "Kolik (týdenní opakování)"), kind: "number" },
            ],
            idFrom: ["bookingId"],
          },
          cancelled: {
            label: L("A booking is cancelled", "Rezervace je zrušena"),
            fields: [...BOOKING_FIELDS, { path: "by", label: L("Cancelled by", "Zrušil(a)"), kind: "person" }],
            idFrom: ["bookingId"],
          },
          confirmed: {
            label: L("A place frees up for a waitlisted booking", "Uvolní se místo pro čekající rezervaci"),
            fields: BOOKING_FIELDS,
            idFrom: ["bookingId"],
          },
          day: {
            label: L("A booking's day (confirmed bookings)", "Den rezervace (potvrzené rezervace)"),
            kind: "date",
            fields: BOOKING_FIELDS,
            idFrom: ["bookingId"],
            due: (call, dates) => {
              const resources = new Map(
                db
                  .select()
                  .from(bookingsResource)
                  .where(eq(bookingsResource.orgId, orgOf(call)))
                  .all()
                  .map((r) => [r.id, r]),
              );
              if (!resources.size) return [];
              return db
                .select()
                .from(bookingsBooking)
                .where(and(eq(bookingsBooking.orgId, orgOf(call)), inArray(bookingsBooking.date, [...dates]), eq(bookingsBooking.status, "confirmed")))
                .all()
                .filter((b) => resources.has(b.resourceId))
                .map((b) => ({ ...facts(b, resources.get(b.resourceId)!), date: b.date }));
            },
          },
        },
        actions: {
          book: {
            label: L("Book a resource", "Rezervovat zdroj"),
            params: [
              { key: "resource", label: L("Resource", "Zdroj"), kind: "number", ref: "resource", required: true },
              { key: "inDays", label: L("In days (0 = today)", "Za dní (0 = dnes)"), kind: "number", required: true },
              { key: "time", label: L("Time (HH:MM)", "Čas (HH:MM)"), kind: "text", required: true },
              { key: "minutes", label: L("Length (minutes)", "Délka (minuty)"), kind: "number", required: true },
              { key: "title", label: L("Title", "Název"), kind: "text", required: true },
              { key: "about", label: L("For (record)", "Pro (záznam)"), kind: "ref" },
              { key: "people", label: L("People on it", "Lidé"), kind: "people" },
            ],
            returns: [
              { path: "ref", label: L("The booking", "Rezervace"), kind: "ref", ref: "booking" },
              { path: "status", label: L("Status", "Stav") },
            ],
            run: async (call, p) => {
              const time = String(p.time).trim();
              if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new OperationError(400, `"${time}" is not a time like 09:30`);
              const r = resourceFor(call, Number(p.resource));
              const result = await self().commands.book(call, {
                resourceId: r.id,
                date: addDays(todayIn(zoneOf(r.orgId), now()), Math.round(Number(p.inDays))),
                time,
                durationMinutes: Math.round(Number(p.minutes)),
                title: String(p.title).slice(0, 200),
                ...(p.about ? { about: String(p.about) } : {}),
                ...(p.people ? { people: (p.people as number[]).slice(0, 20) } : {}),
                waitlist: true,
              });
              const b = result.bookings[0];
              if (!b) throw new OperationError(409, `can't book: ${result.skipped[0]?.reason ?? "unknown"}`);
              return { ref: `booking:${b.id}`, bookingId: b.id, status: b.status };
            },
          },
          cancel: {
            label: L("Cancel a booking", "Zrušit rezervaci"),
            params: [bookingParam],
            run: async (call, p) => {
              const id = Number(parseRef(String(p.booking))?.id);
              await self().commands.cancel(call, { id });
            },
          },
        },
      });

      const records = defineRecords<Caller>({
        resource: {
          label: L("Resource", "Zdroj"),
          search: (call, query, limit) =>
            db
              .select()
              .from(bookingsResource)
              .where(eq(bookingsResource.orgId, orgOf(call)))
              .all()
              .filter((r) => matchesQuery(r.name, query))
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .slice(0, limit)
              .map((r) => ({ id: r.id, label: r.name, ...(r.kind ? { hint: r.kind } : {}) })),
          get: (call, ids) =>
            db
              .select()
              .from(bookingsResource)
              .where(and(eq(bookingsResource.orgId, orgOf(call)), inArray(bookingsResource.id, ids.map(Number).filter(Number.isInteger))))
              .all()
              .map((r) => ({ id: r.id, label: r.name, ...(r.kind ? { hint: r.kind } : {}) })),
        },
        booking: {
          label: L("Booking", "Rezervace"),
          search: async (call, query, limit) => {
            const names = resourceNames(call);
            const rows = db
              .select()
              .from(bookingsBooking)
              .where(and(eq(bookingsBooking.orgId, orgOf(call)), ne(bookingsBooking.status, "cancelled"), gte(bookingsBooking.endsAt, now())))
              .orderBy(asc(bookingsBooking.startsAt))
              .limit(500)
              .all();
            // A weekly series is one result: its next occurrence.
            const seen = new Set<number>();
            return (await visible(call, rows))
              .filter((b) => b.title && matchesQuery(b.title, query))
              .filter((b) => b.seriesId === null || (!seen.has(b.seriesId) && seen.add(b.seriesId)))
              .slice(0, limit)
              .map((b) => ({ id: b.id, label: b.title, hint: `${names.get(b.resourceId) ?? ""} · ${b.date} ${b.time}` }));
          },
          get: async (call, ids) => {
            const names = resourceNames(call);
            const wanted = ids.map(Number).filter(Number.isInteger);
            if (!wanted.length) return [];
            const rows = db
              .select()
              .from(bookingsBooking)
              .where(and(eq(bookingsBooking.orgId, orgOf(call)), inArray(bookingsBooking.id, wanted)))
              .all();
            return (await visible(call, rows)).map((b) => ({
              id: b.id,
              label: b.title || names.get(b.resourceId) || `#${b.id}`,
              hint: `${names.get(b.resourceId) ?? ""} · ${b.date} ${b.time}`,
            }));
          },
        },
      });
      const resourceNames = (call: Caller) =>
        new Map(
          db
            .select()
            .from(bookingsResource)
            .where(eq(bookingsResource.orgId, orgOf(call)))
            .all()
            .map((r) => [r.id, r.name]),
        );

      // Counts include bookings about records the caller can't see: they see that time as busy anyway.
      const confirmed = (call: Caller, from: string, to: string) =>
        db
          .select({ date: bookingsBooking.date, minutes: bookingsBooking.durationMinutes })
          .from(bookingsBooking)
          .where(
            and(
              eq(bookingsBooking.orgId, orgOf(call)),
              eq(bookingsBooking.status, "confirmed"),
              gte(bookingsBooking.date, from),
              lte(bookingsBooking.date, to),
            ),
          )
          .all();
      const metrics = defineMetrics<Caller>(
        {
          bookings: {
            label: L("Bookings", "Rezervace"),
            unit: "count",
            points: (call, from, to) => confirmed(call, from, to).map((b) => ({ date: b.date, value: 1 })),
          },
          hours: {
            label: L("Booked hours", "Rezervované hodiny"),
            unit: "hours",
            points: (call, from, to) => confirmed(call, from, to).map((b) => ({ date: b.date, value: b.minutes / 60 })),
          },
          waitlist: {
            label: L("On the waitlist", "Na čekací listině"),
            unit: "count",
            current: (call) =>
              db
                .select({ id: bookingsBooking.id })
                .from(bookingsBooking)
                .where(
                  and(
                    eq(bookingsBooking.orgId, orgOf(call)),
                    eq(bookingsBooking.status, "waitlisted"),
                    gte(bookingsBooking.date, todayIn(zoneOf(orgOf(call)), now())),
                  ),
                )
                .all().length,
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const rows = db
            .select()
            .from(bookingsBooking)
            .where(eq(bookingsBooking.about, `${clientTarget}:${clientId}`))
            .all();
          return rows.length ? { bookings: rows.map(bookingDto) } : undefined;
        },
        erase: (_call, clientId) => ({
          removed: db
            .delete(bookingsBooking)
            .where(eq(bookingsBooking.about, `${clientTarget}:${clientId}`))
            .run().changes,
        }),
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const rows = db.select().from(bookingsBooking).all();
          const made = rows.filter((b) => b.bookedBy === userId).length;
          const on = rows.filter((b) => json<number[]>(b.people, []).includes(userId)).length;
          return made || on ? { bookingsMade: made, bookingsOn: on } : undefined;
        },
        // Bookings stay with the resource; the person leaves them.
        erase: (_call, userId) => {
          let changes = db.update(bookingsBooking).set({ bookedBy: null }).where(eq(bookingsBooking.bookedBy, userId)).run().changes;
          for (const b of db.select().from(bookingsBooking).all()) {
            const people = json<number[]>(b.people, []);
            if (!people.includes(userId)) continue;
            db.update(bookingsBooking)
              .set({ people: JSON.stringify(people.filter((p) => p !== userId)) })
              .where(eq(bookingsBooking.id, b.id))
              .run();
            changes++;
          }
          return { anonymized: changes };
        },
      });

      const context = async (call: Caller, refs: readonly string[], language: string): Promise<ContextItem[]> => {
        const cs = language === "cs";
        const names = resourceNames(call);
        const line = (b: Booking) =>
          `${b.date} ${b.time}–${timeOf(minutesOf(b.time) + b.durationMinutes)} ${names.get(b.resourceId) ?? ""}: ${b.title || (cs ? "obsazeno" : "busy")}${b.status === "waitlisted" ? (cs ? " (čeká na místo)" : " (waitlisted)") : ""}`;
        const upcoming = (where: ReturnType<typeof eq>) =>
          db
            .select()
            .from(bookingsBooking)
            .where(and(eq(bookingsBooking.orgId, orgOf(call)), where, ne(bookingsBooking.status, "cancelled"), gte(bookingsBooking.endsAt, now())))
            .orderBy(asc(bookingsBooking.startsAt))
            .limit(15)
            .all();
        const items: ContextItem[] = [];
        for (const target of new Set(refs)) {
          const r = parseRef(target);
          if (!r) continue;
          if (r.type === "resource") {
            const res = db
              .select()
              .from(bookingsResource)
              .where(and(eq(bookingsResource.orgId, orgOf(call)), eq(bookingsResource.id, Number(r.id))))
              .get();
            if (!res) continue;
            const rows = await visible(call, upcoming(eq(bookingsBooking.resourceId, res.id)));
            const open = openOf(res);
            items.push({
              ref: target,
              title: `${cs ? "Zdroj" : "Resource"} ${res.name}`,
              facts: { kind: res.kind || null, capacity: res.capacity, open: `${open.from}–${open.to}` },
              text: rows.map(line).join("\n"),
              link: null,
            });
          } else if (r.type === "booking") {
            const row = db
              .select()
              .from(bookingsBooking)
              .where(and(eq(bookingsBooking.orgId, orgOf(call)), eq(bookingsBooking.id, Number(r.id))))
              .get();
            if (!row) continue;
            const [b] = await visible(call, [row]);
            items.push({
              ref: target,
              title: `${cs ? "Rezervace" : "Booking"} ${b!.title}`,
              facts: { status: b!.status, about: b!.about },
              text: [line(b!), b!.notes].filter(Boolean).join("\n"),
              link: null,
            });
          } else if (await allowed(call, target, "read")) {
            const rows = upcoming(eq(bookingsBooking.about, target)).map(bookingDto);
            if (rows.length) items.push({ ref: target, title: cs ? "Rezervace" : "Bookings", facts: {}, text: rows.map(line).join("\n"), link: null });
          }
        }
        return items;
      };

      return {
        queries: {
          resources: (call, { includeArchived }) =>
            db
              .select()
              .from(bookingsResource)
              .where(and(eq(bookingsResource.orgId, orgOf(call)), ...(includeArchived ? [] : [eq(bookingsResource.archived, false)])))
              .all()
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .map(resourceDto),
          schedule: async (call, { from, to, resourceIds, includeCancelled }) => {
            if (to < from || daysBetween(from, to) > 62) throw new OperationError(400, "at most 62 days, from before to");
            const all = db
              .select()
              .from(bookingsBooking)
              .where(and(eq(bookingsBooking.orgId, orgOf(call)), gte(bookingsBooking.date, from), lte(bookingsBooking.date, to)))
              .orderBy(asc(bookingsBooking.startsAt), asc(bookingsBooking.id))
              .all();
            const wanted = all.filter((b) => (!resourceIds || resourceIds.includes(b.resourceId)) && (includeCancelled || b.status !== "cancelled"));
            // People's clashes across every resource, shown on the bookings asked for.
            const peopleOf = new Map(all.map((b) => [String(b.id), json<number[]>(b.people, [])]));
            const clashes = findClashes(
              all
                .filter((b) => b.status === "confirmed")
                .map((b) => ({
                  key: String(b.id),
                  date: b.date,
                  time: b.time,
                  durationMinutes: b.durationMinutes,
                  people: peopleOf.get(String(b.id))!,
                  resources: [],
                })),
            );
            const ids = new Set(wanted.map((b) => String(b.id)));
            return {
              bookings: await visible(call, wanted),
              clashes: [...clashes].flatMap(([key, list]) =>
                ids.has(key)
                  ? list.map((c) => ({
                      bookingId: Number(key),
                      withId: Number(c.with.key),
                      personId: peopleOf.get(key)!.find((p) => c.with.people.includes(p))!,
                    }))
                  : [],
              ),
            };
          },
          free: (call, { resourceId, from, to, durationMinutes, stepMinutes }) => {
            if (to < from || daysBetween(from, to) > 13) throw new OperationError(400, "at most 14 days, from before to");
            const r = resourceFor(call, resourceId);
            const open = openOf(r);
            const out = [];
            for (let date = from; date <= to; date = addDays(date, 1)) {
              if (!open.days.includes(weekdayOf(date))) {
                out.push({ date, times: [] });
                continue;
              }
              const taken = confirmedOn(r.id, date).map(span);
              const window = { from: minutesOf(open.from), to: minutesOf(open.to) };
              // A start is free when fewer than `capacity` bookings run at its busiest moment.
              const starts = freeStarts(window, [], durationMinutes, stepMinutes ?? 30).filter(
                (s) => peak(taken, s, s + durationMinutes) < r.capacity && zonedToUtc(date, timeOf(s), zoneOf(r.orgId)) >= now(),
              );
              out.push({ date, times: starts.map(timeOf) });
            }
            return out;
          },
          mine: (call, { limit }) =>
            db
              .select()
              .from(bookingsBooking)
              .where(and(eq(bookingsBooking.orgId, orgOf(call)), ne(bookingsBooking.status, "cancelled"), gte(bookingsBooking.endsAt, now())))
              .orderBy(asc(bookingsBooking.startsAt))
              .all()
              .filter((b) => b.bookedBy === call.userId || json<number[]>(b.people, []).includes(call.userId))
              .slice(0, limit ?? 20)
              .map(bookingDto),
          about: async (call, { about, past }) => {
            if (!(await allowed(call, about, "read"))) throw new OperationError(404, "no such record");
            return db
              .select()
              .from(bookingsBooking)
              .where(
                and(
                  eq(bookingsBooking.orgId, orgOf(call)),
                  eq(bookingsBooking.about, about),
                  ne(bookingsBooking.status, "cancelled"),
                  ...(past ? [] : [gte(bookingsBooking.endsAt, now())]),
                ),
              )
              .orderBy(asc(bookingsBooking.startsAt))
              .limit(200)
              .all()
              .map(bookingDto);
          },
          lookup: records.lookup,
          context: (call, { refs = [], language }) => context(call, refs, language),
          portal: (call, { subject, language }) => {
            const names = resourceNames(call);
            const cs = language === "cs";
            return db
              .select()
              .from(bookingsBooking)
              .where(
                and(
                  eq(bookingsBooking.orgId, orgOf(call)),
                  eq(bookingsBooking.about, subject),
                  eq(bookingsBooking.status, "confirmed"),
                  gte(bookingsBooking.endsAt, now()),
                ),
              )
              .orderBy(asc(bookingsBooking.startsAt))
              .limit(50)
              .all()
              .map((b) => ({
                id: String(b.id),
                section: "bookings",
                sectionLabel: cs ? "Vaše termíny" : "Your appointments",
                title: `${b.date} ${b.time} · ${b.title}`,
                body: `${names.get(b.resourceId) ?? ""}, ${b.durationMinutes} min`,
                date: iso(b.startsAt),
              }));
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          automation: automation.catalog,
          automationDue: automation.due,
        },
        commands: {
          saveResource: async (call, input) => {
            if (!(await ctx.can(call, "bookings:manageResources"))) throw new OperationError(403, "managing resources needs bookings:manageResources");
            const values = {
              name: input.name,
              ...(input.kind === undefined ? {} : { kind: input.kind }),
              ...(input.description === undefined ? {} : { description: input.description }),
              ...(input.capacity === undefined ? {} : { capacity: input.capacity }),
              ...(input.open === undefined ? {} : { open: JSON.stringify(input.open) }),
              ...(input.color === undefined ? {} : { color: input.color }),
              ...(input.archived === undefined ? {} : { archived: input.archived }),
            };
            const row =
              input.id === undefined
                ? db
                    .insert(bookingsResource)
                    .values({ orgId: orgOf(call), open: JSON.stringify(ALWAYS_OPEN), createdAt: now(), ...values })
                    .returning()
                    .get()
                : (resourceFor(call, input.id), db.update(bookingsResource).set(values).where(eq(bookingsResource.id, input.id)).returning().get());
            // More capacity or longer hours can make room for the waitlist.
            if (input.id !== undefined) {
              const days = db
                .selectDistinct({ date: bookingsBooking.date })
                .from(bookingsBooking)
                .where(and(eq(bookingsBooking.resourceId, row.id), eq(bookingsBooking.status, "waitlisted")))
                .all();
              await promote(
                call,
                days.map((d) => ({ resourceId: row.id, date: d.date })),
              );
            }
            await changed(call);
            return resourceDto(row);
          },
          book: async (call, input) => {
            const r = resourceFor(call, input.resourceId);
            if (r.archived) throw new OperationError(409, "this resource is archived");
            if (input.about && !(await allowed(call, input.about, "write"))) throw new OperationError(404, "no such record");
            const dates = [input.date];
            if (input.repeat) {
              if (input.repeat.until < input.date) throw new OperationError(400, "the repeat ends before it starts");
              for (let d = addDays(input.date, 7 * input.repeat.everyWeeks); d <= input.repeat.until; d = addDays(d, 7 * input.repeat.everyWeeks)) {
                if (dates.length >= MAX_OCCURRENCES) throw new OperationError(400, `at most ${MAX_OCCURRENCES} bookings at once`);
                dates.push(d);
              }
            }
            const zone = zoneOf(r.orgId);
            const made: BookingRow[] = [];
            const skipped: { date: string; reason: SkipReason }[] = [];
            let seriesId: number | null = null;
            for (const date of dates) {
              const why = problem(r, date, input.time, input.durationMinutes);
              if (why && !(why === "full" && input.waitlist)) {
                skipped.push({ date, reason: why });
                continue;
              }
              const startsAt = zonedToUtc(date, input.time, zone);
              const row = db
                .insert(bookingsBooking)
                .values({
                  orgId: orgOf(call),
                  resourceId: r.id,
                  seriesId,
                  date,
                  time: input.time,
                  durationMinutes: input.durationMinutes,
                  startsAt,
                  endsAt: startsAt + input.durationMinutes * 60_000,
                  title: input.title,
                  notes: input.notes ?? "",
                  about: input.about ?? null,
                  people: JSON.stringify([...new Set(input.people ?? [])]),
                  status: why === "full" ? "waitlisted" : "confirmed",
                  bookedBy: call.userId,
                  createdAt: now(),
                })
                .returning()
                .get();
              // A repeat's bookings share the first one's id.
              if (dates.length > 1 && seriesId === null) {
                seriesId = row.id;
                db.update(bookingsBooking).set({ seriesId }).where(eq(bookingsBooking.id, row.id)).run();
                row.seriesId = seriesId;
              }
              made.push(row);
            }
            if (made.length) {
              await changed(call);
              await ctx.emit(call, "booked", { ...facts(made[0]!, r), occurrences: made.length });
            }
            return { bookings: made.map(bookingDto), skipped };
          },
          update: async (call, input) => {
            const b = bookingFor(call, input.id);
            await mayChange(call, b);
            if (b.status === "cancelled") throw new OperationError(409, "this booking is cancelled");
            if (input.about && input.about !== b.about && !(await allowed(call, input.about, "write"))) throw new OperationError(404, "no such record");
            const r = input.resourceId === undefined ? resourceFor(call, b.resourceId) : resourceFor(call, input.resourceId);
            const date = input.date ?? b.date;
            const time = input.time ?? b.time;
            const duration = input.durationMinutes ?? b.durationMinutes;
            const moved = r.id !== b.resourceId || date !== b.date || time !== b.time || duration !== b.durationMinutes;
            let status = b.status;
            if (moved) {
              const why = problem(r, date, time, duration, b.id);
              if (why === "full" && b.status === "waitlisted") status = "waitlisted";
              else if (why) throw new OperationError(409, `can't move it there: ${why}`);
              else status = "confirmed";
            }
            const startsAt = zonedToUtc(date, time, zoneOf(r.orgId));
            const row = db
              .update(bookingsBooking)
              .set({
                resourceId: r.id,
                date,
                time,
                durationMinutes: duration,
                startsAt,
                endsAt: startsAt + duration * 60_000,
                status,
                ...(input.title === undefined ? {} : { title: input.title }),
                ...(input.notes === undefined ? {} : { notes: input.notes }),
                ...(input.about === undefined ? {} : { about: input.about }),
                ...(input.people === undefined ? {} : { people: JSON.stringify([...new Set(input.people)]) }),
              })
              .where(eq(bookingsBooking.id, b.id))
              .returning()
              .get();
            // The place it left may let someone off the waitlist.
            if (moved && b.status === "confirmed") await promote(call, [{ resourceId: b.resourceId, date: b.date }]);
            await changed(call);
            return bookingDto(row);
          },
          cancel: async (call, { id, following }) => {
            const b = bookingFor(call, id);
            await mayChange(call, b);
            const rows =
              following && b.seriesId !== null
                ? db
                    .select()
                    .from(bookingsBooking)
                    .where(and(eq(bookingsBooking.seriesId, b.seriesId), gte(bookingsBooking.date, b.date), ne(bookingsBooking.status, "cancelled")))
                    .all()
                : b.status === "cancelled"
                  ? []
                  : [b];
            const r = resourceFor(call, b.resourceId);
            for (const row of rows) {
              const done = db.update(bookingsBooking).set({ status: "cancelled", cancelledAt: now() }).where(eq(bookingsBooking.id, row.id)).returning().get();
              await ctx.emit(call, "cancelled", { ...facts(done, row.resourceId === r.id ? r : resourceFor(call, row.resourceId)), by: call.userId });
            }
            const confirmed = await promote(
              call,
              rows.filter((x) => x.status === "confirmed").map((x) => ({ resourceId: x.resourceId, date: x.date })),
            );
            if (rows.length) await changed(call);
            return { cancelled: rows.length, confirmed };
          },
          automate: automation.automate,
        },
      };
    },
  });
}
