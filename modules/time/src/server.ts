import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { toCsv, type Sheet } from "@hakeee/export";
import { iso, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { and, asc, eq, gte, lte, type SQL } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { timeContract, type Entry, type Timer } from "./contract.js";
import * as schema from "./schema.js";

const { timeEntry, timeTimer } = schema;
type Row = typeof timeEntry.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });
const DAY = 86_400_000;

export interface TimeOptions extends ModuleOptions {
  /** Who may log time on (and see the time of) a record of another module, per type; time on types without a rule is refused. */
  access: Readonly<Record<string, RefAccess>>;
  /** The day a stopped timer's entry goes on, in this time zone. Default UTC. */
  timeZone?: string;
  /** A person's name for the CSV (default "User 3"). */
  personName?: (userId: number) => string | Promise<string>;
  /** Privacy: which ref type is the client subject (`client:<id>`). Default `client`. */
  clientTarget?: string;
}

/** The day of an instant in a time zone, `YYYY-MM-DD`. */
export const dayIn = (ms: number, timeZone = "UTC") =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

export function createTimeServer(options: TimeOptions) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  return defineServerModule({
    contract: timeContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;

      const toDto = (r: Row): Entry => ({
        id: r.id,
        userId: r.userId,
        date: r.date,
        minutes: r.minutes,
        about: r.about,
        note: r.note,
        billable: r.billable,
        createdAt: iso(r.createdAt),
      });
      const allowed = async (call: Caller, about: string, mode: "read" | "write") => {
        const ref = parseRef(about);
        const rule = ref && options.access[ref.type];
        return !!rule && !!ref && (await rule(call, ref, mode));
      };
      const requireAccess = async (call: Caller, about: string | null | undefined, mode: "read" | "write") => {
        if (about && !(await allowed(call, about, mode))) throw new OperationError(404, "no such record");
      };
      const manager = (call: Caller) => ctx.can(call, "time:manageAll");
      const range = (from: string, to: string) => {
        const days = (Date.parse(to) - Date.parse(from)) / DAY;
        if (!(days >= 0)) throw new OperationError(400, "`to` is before `from`");
        if (days > 366) throw new OperationError(400, "at most 366 days at a time");
      };
      /**
       * The entries a caller sees between two dates: everyone's on a record
       * they may see; otherwise their own, someone's or everyone's (manageAll).
       */
      const scoped = async (call: Caller, q: { from: string; to: string; userId?: number; about?: string }, everyone: boolean) => {
        range(q.from, q.to);
        const where: SQL[] = [eq(timeEntry.orgId, orgOf(call)), gte(timeEntry.date, q.from), lte(timeEntry.date, q.to)];
        if (q.about) {
          await requireAccess(call, q.about, "read");
          where.push(eq(timeEntry.about, q.about));
          if (q.userId !== undefined) where.push(eq(timeEntry.userId, q.userId));
        } else {
          const all = await manager(call);
          if (q.userId !== undefined && q.userId !== call.userId && !all) throw new OperationError(403, "seeing someone else's time needs time:manageAll");
          if (q.userId !== undefined) where.push(eq(timeEntry.userId, q.userId));
          else if (!(everyone && all)) where.push(eq(timeEntry.userId, call.userId));
        }
        return db
          .select()
          .from(timeEntry)
          .where(and(...where))
          .orderBy(asc(timeEntry.date), asc(timeEntry.id))
          .all();
      };
      const entryFor = async (call: Caller, id: number) => {
        const row = db
          .select()
          .from(timeEntry)
          .where(and(eq(timeEntry.id, id), eq(timeEntry.orgId, orgOf(call))))
          .get();
        if (!row || (row.userId !== call.userId && !(await manager(call)))) throw new OperationError(404, "no such entry");
        return row;
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      const insert = async (call: Caller, e: { userId: number; date: string; minutes: number; about?: string | null; note?: string; billable?: boolean }) => {
        const row = db
          .insert(timeEntry)
          .values({
            orgId: orgOf(call),
            userId: e.userId,
            date: e.date,
            minutes: e.minutes,
            about: e.about ?? null,
            note: e.note?.trim() ?? "",
            billable: e.billable ?? false,
            createdAt: now(),
          })
          .returning()
          .get();
        await ctx.emit(call, "logged", {
          orgId: row.orgId,
          entryId: row.id,
          userId: row.userId,
          date: row.date,
          minutes: row.minutes,
          about: row.about,
          note: row.note,
          billable: row.billable,
          at: row.createdAt,
        });
        await changed(call);
        return toDto(row);
      };
      const timerRow = (call: Caller) =>
        db
          .select()
          .from(timeTimer)
          .where(and(eq(timeTimer.orgId, orgOf(call)), eq(timeTimer.userId, call.userId)))
          .get();
      const timerDto = (r: typeof timeTimer.$inferSelect): Timer => ({ startedAt: r.startedAt, about: r.about, note: r.note, billable: r.billable });
      const stop = async (call: Caller) => {
        const t = timerRow(call);
        if (!t) return null;
        db.delete(timeTimer)
          .where(and(eq(timeTimer.orgId, t.orgId), eq(timeTimer.userId, t.userId)))
          .run();
        const ms = now() - t.startedAt;
        if (ms < 30_000) {
          await changed(call);
          return null;
        }
        const minutes = Math.min(24 * 60, Math.max(1, Math.round(ms / 60_000)));
        return insert(call, { userId: call.userId, date: dayIn(t.startedAt, options.timeZone), minutes, about: t.about, note: t.note, billable: t.billable });
      };

      const automation = defineAutomation<Caller>({
        contract: timeContract,
        triggers: {
          logged: {
            label: L("Time is logged", "Je zapsán čas"),
            fields: [
              { path: "userId", label: L("Person", "Osoba"), kind: "person" },
              { path: "about", label: L("Record", "Záznam"), kind: "ref" },
              { path: "minutes", label: L("Minutes", "Minuty") },
              { path: "date", label: L("Day", "Den"), kind: "date" },
              { path: "note", label: L("Note", "Poznámka") },
              { path: "billable", label: L("Billable", "K fakturaci") },
            ],
            idFrom: ["entryId"],
          },
        },
        actions: {
          log: {
            label: L("Log time", "Zapsat čas"),
            params: [
              { key: "person", label: L("Person", "Osoba"), kind: "person", required: true },
              { key: "minutes", label: L("Minutes", "Minuty"), kind: "number", required: true },
              { key: "about", label: L("Record", "Záznam"), kind: "ref" },
              { key: "note", label: L("Note", "Poznámka"), kind: "text" },
              { key: "billable", label: L("Billable", "K fakturaci"), kind: "boolean" },
            ],
            run: async (call, p) => {
              const minutes = Math.round(Number(p.minutes));
              if (!(minutes >= 1 && minutes <= 24 * 60)) throw new OperationError(400, "minutes must be between 1 and 1440");
              await requireAccess(call, p.about ? String(p.about) : null, "write");
              const e = await insert(call, {
                userId: Number(p.person),
                date: dayIn(now(), options.timeZone),
                minutes,
                about: p.about ? String(p.about) : null,
                note: p.note ? String(p.note) : "",
                billable: p.billable === true,
              });
              return { entryId: e.id };
            },
          },
        },
      });

      const hoursOn = async (call: Caller, from: string, to: string, billableOnly: boolean) => {
        const where: SQL[] = [eq(timeEntry.orgId, orgOf(call)), gte(timeEntry.date, from), lte(timeEntry.date, to)];
        if (!(await manager(call))) where.push(eq(timeEntry.userId, call.userId));
        if (billableOnly) where.push(eq(timeEntry.billable, true));
        return db
          .select({ date: timeEntry.date, minutes: timeEntry.minutes })
          .from(timeEntry)
          .where(and(...where))
          .all()
          .map((r) => ({ date: r.date, value: r.minutes / 60 }));
      };
      const metrics = defineMetrics<Caller>(
        {
          hours: { label: L("Hours logged", "Odpracované hodiny"), unit: "hours", points: (call, from, to) => hoursOn(call, from, to, false) },
          billable: { label: L("Billable hours", "Hodiny k fakturaci"), unit: "hours", points: (call, from, to) => hoursOn(call, from, to, true) },
        },
        { error: (m) => new OperationError(400, m) },
      );

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const rows = db.select().from(timeEntry).where(eq(timeEntry.userId, userId)).all();
          return rows.length ? { timeEntries: rows.map(toDto) } : undefined;
        },
        erase: (_call, userId) => {
          db.delete(timeTimer).where(eq(timeTimer.userId, userId)).run();
          return { removed: db.delete(timeEntry).where(eq(timeEntry.userId, userId)).run().changes };
        },
      });
      // Time on a client is the staff member's work: it stays, without the link to them or the note.
      ctx.privacy.handle(clientTarget, {
        export: (_call, id) => {
          const rows = db
            .select()
            .from(timeEntry)
            .where(eq(timeEntry.about, `${clientTarget}:${id}`))
            .all();
          return rows.length ? { timeSpent: rows.map((r) => ({ date: r.date, minutes: r.minutes, note: r.note })) } : undefined;
        },
        erase: (_call, id) => {
          db.update(timeTimer)
            .set({ about: null, note: "" })
            .where(eq(timeTimer.about, `${clientTarget}:${id}`))
            .run();
          return {
            anonymized: db
              .update(timeEntry)
              .set({ about: null, note: "" })
              .where(eq(timeEntry.about, `${clientTarget}:${id}`))
              .run().changes,
          };
        },
      });

      return {
        queries: {
          entries: async (call, q) => (await scoped(call, q, !!q.about)).map(toDto),
          report: async (call, { from, to, by, about }) => {
            const rows = await scoped(call, { from, to, about }, true);
            const groups = new Map<string, { key: string; minutes: number; billable: number; entries: number }>();
            for (const r of rows) {
              const key = by === "person" ? String(r.userId) : by === "day" ? r.date : (r.about ?? "");
              const g = groups.get(key) ?? { key, minutes: 0, billable: 0, entries: 0 };
              g.minutes += r.minutes;
              if (r.billable) g.billable += r.minutes;
              g.entries++;
              groups.set(key, g);
            }
            const out = [...groups.values()];
            return by === "day" ? out.sort((a, b) => a.key.localeCompare(b.key)) : out.sort((a, b) => b.minutes - a.minutes || a.key.localeCompare(b.key));
          },
          csv: async (call, { from, to, about }) => {
            const rows = await scoped(call, { from, to, about }, true);
            const names = new Map<number, string>();
            for (const id of new Set(rows.map((r) => r.userId))) names.set(id, options.personName ? await options.personName(id) : `User ${id}`);
            const sheet: Sheet = {
              name: "Time",
              columns: [
                { label: "Date", type: "date" },
                { label: "Person" },
                { label: "Minutes", type: "number" },
                { label: "Hours", type: "number" },
                { label: "Record" },
                { label: "Note" },
                { label: "Billable" },
              ],
              rows: rows.map((r) => ({
                cells: [r.date, names.get(r.userId)!, r.minutes, Math.round((r.minutes / 60) * 100) / 100, r.about ?? "", r.note, r.billable ? "yes" : "no"],
              })),
            };
            const filename = `time-${from}-${to}.csv`;
            return { filename, text: toCsv(sheet) };
          },
          timer: (call) => {
            const t = timerRow(call);
            return t ? timerDto(t) : null;
          },
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const items: ContextItem[] = [];
            for (const ref of new Set(refs)) {
              if (!(await allowed(call, ref, "read"))) continue;
              const rows = db
                .select()
                .from(timeEntry)
                .where(and(eq(timeEntry.orgId, orgOf(call)), eq(timeEntry.about, ref)))
                .orderBy(asc(timeEntry.date))
                .all();
              if (!rows.length) continue;
              const total = rows.reduce((n, r) => n + r.minutes, 0);
              const billable = rows.filter((r) => r.billable).reduce((n, r) => n + r.minutes, 0);
              items.push({
                ref,
                title: cs ? "Odpracovaný čas" : "Time spent",
                facts: {
                  [cs ? "hodin celkem" : "hours"]: Math.round((total / 60) * 10) / 10,
                  [cs ? "hodin k fakturaci" : "billable hours"]: Math.round((billable / 60) * 10) / 10,
                },
                text: rows
                  .slice(-10)
                  .map((r) => `${r.date}: ${r.minutes} min${r.note ? ` (${r.note.slice(0, 200)})` : ""}`)
                  .join("\n"),
                link: null,
              });
            }
            return items;
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          automation: automation.catalog,
        },
        commands: {
          log: async (call, { userId, ...e }) => {
            const who = userId ?? call.userId;
            if (who !== call.userId && !(await manager(call))) throw new OperationError(403, "logging someone else's time needs time:manageAll");
            await requireAccess(call, e.about, "write");
            return insert(call, { ...e, userId: who });
          },
          update: async (call, { id, ...patch }) => {
            const row = await entryFor(call, id);
            if (patch.about !== undefined && patch.about !== row.about) await requireAccess(call, patch.about, "write");
            const next = db
              .update(timeEntry)
              .set({
                ...(patch.date !== undefined && { date: patch.date }),
                ...(patch.minutes !== undefined && { minutes: patch.minutes }),
                ...(patch.about !== undefined && { about: patch.about }),
                ...(patch.note !== undefined && { note: patch.note.trim() }),
                ...(patch.billable !== undefined && { billable: patch.billable }),
              })
              .where(eq(timeEntry.id, row.id))
              .returning()
              .get();
            await changed(call);
            return toDto(next);
          },
          remove: async (call, { id }) => {
            const row = await entryFor(call, id);
            db.delete(timeEntry).where(eq(timeEntry.id, row.id)).run();
            await changed(call);
            return { removed: true };
          },
          start: async (call, { about, note, billable }) => {
            await requireAccess(call, about, "write");
            await stop(call);
            const row = {
              orgId: orgOf(call),
              userId: call.userId,
              startedAt: now(),
              about: about ?? null,
              note: note?.trim() ?? "",
              billable: billable ?? false,
            };
            db.insert(timeTimer).values(row).run();
            await changed(call);
            return timerDto(row);
          },
          stop: (call) => stop(call),
          automate: automation.automate,
        },
      };
    },
  });
}
