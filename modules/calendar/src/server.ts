import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { say, type Label } from "@hakeee/module-kit/automation";
import { todayIn } from "@hakeee/schedule";
import { and, asc, eq } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { calendarContract, type Feed, type FeedPart } from "./contract.js";
import { buildCalendar, type IcsEvent } from "./ics.js";
import * as schema from "./schema.js";

export { buildCalendar, type IcsEvent } from "./ics.js";

const { calendarFeed } = schema;
type Row = typeof calendarFeed.$inferSelect;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
/** Links a person can have in an org. */
const MAX_FEEDS = 50;

export interface FeedChoice {
  value: string;
  label: Label;
  /** No longer offered; links that have it keep its events. */
  archived?: boolean;
}

/** One way to narrow a source's events ("Who", "Course"). */
export interface FeedField {
  label: Label;
  /** What nothing picked means ("Everyone"). */
  all: Label;
  /**
   * What `owner` may pick, asked when they arrange a link and at every fetch: a pick that isn't among them any more
   * (a project they left) gives no events, and never widens the link to everything.
   */
  choices: (owner: Caller, orgId: number) => readonly FeedChoice[] | Promise<readonly FeedChoice[]>;
  /** Picked when someone starts a new link. */
  initial?: readonly string[];
}

/** Something a source's events can also say ("Trainer", "Notes"); the person switches it on or off per link. */
export interface FeedDetail {
  label: Label;
  /** On unless they switch it off. Leave it out for what a link that leaks shouldn't say by itself. */
  initial?: boolean;
}

export interface FeedSourceDef {
  label: Label;
  fields?: Readonly<Record<string, FeedField>>;
  details?: Readonly<Record<string, FeedDetail>>;
  /**
   * The events, computed as the owner (call other modules with `owner`, so IAM applies). A field without picks is left out of `picks`.
   * `details` has the keys switched on. An event's `url` is the page it's on, absolute: calendar apps show it as its link.
   */
  events: (
    owner: Caller,
    picks: Readonly<Partial<Record<string, readonly string[]>>>,
    orgId: number,
    details: ReadonlySet<string>,
  ) => readonly IcsEvent[] | Promise<readonly IcsEvent[]>;
}

export interface CalendarOptions extends ModuleOptions {
  /** What links can be made of, by key. The first is what a new link starts with. */
  sources: Readonly<Record<string, FeedSourceDef>>;
  /** The time zone wall-clock times are in, per org. */
  timeZoneOf: (orgId: number) => string;
  /** Owners whose links stop working (disabled or erased accounts). */
  ownerActive?: (userId: number) => boolean | Promise<boolean>;
  /** Whether `owner` may have links in the org (still a member). Checked at every fetch too. */
  allowed?: (owner: Caller, orgId: number) => boolean | Promise<boolean>;
  productId?: string;
}

export function createCalendarServer(options: CalendarOptions) {
  const { orgOf, now } = resolveOptions(options);
  const sourceOf = (key: string): FeedSourceDef | undefined => (Object.hasOwn(options.sources, key) ? options.sources[key] : undefined);
  return defineServerModule({
    contract: calendarContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const partsOf = (r: Row) => json<FeedPart[]>(r.parts, []);
      const toDto = (r: Row): Feed => ({ id: r.id, name: r.name, parts: partsOf(r), createdAt: iso(r.createdAt), lastUsedAt: isoOrNull(r.lastUsedAt) });
      const mayHave = async (owner: Caller, orgId: number) => !options.allowed || (await options.allowed(owner, orgId));

      /** Refuses what the app doesn't have or the caller may not pick, and drops empty fields and repeated picks. */
      const checked = async (call: Caller, orgId: number, parts: readonly FeedPart[], before: readonly FeedPart[] = []): Promise<FeedPart[]> => {
        const out: FeedPart[] = [];
        for (const part of parts) {
          const def = sourceOf(part.source);
          if (!def) throw new OperationError(400, `unknown calendar source "${part.source}"`);
          const picks: Record<string, string[]> = {};
          for (const [key, values] of Object.entries(part.picks)) {
            if (!values.length) continue;
            const field = def.fields && Object.hasOwn(def.fields, key) ? def.fields[key] : undefined;
            if (!field) throw new OperationError(400, `"${part.source}" has no "${key}"`);
            // Picks the link had already may stay, so one that's gone doesn't block changing the rest.
            const known = new Set([
              ...(await field.choices(call, orgId)).map((c) => c.value),
              ...before.flatMap((b) => (b.source === part.source ? (b.picks[key] ?? []) : [])),
            ]);
            if (values.some((v) => !known.has(v))) throw new OperationError(404, "not found");
            picks[key] = [...new Set(values)];
          }
          const unknown = part.details?.find((d) => !Object.hasOwn(def.details ?? {}, d));
          if (unknown !== undefined) throw new OperationError(400, `"${part.source}" has no detail "${unknown}"`);
          out.push({ source: part.source, picks, ...(part.details ? { details: [...new Set(part.details)] } : {}) });
        }
        return out;
      };

      /** The events of all parts, each once. */
      const eventsOf = async (owner: Caller, orgId: number, parts: readonly FeedPart[]): Promise<IcsEvent[]> => {
        const events = new Map<string, IcsEvent>();
        for (const part of parts) {
          const def = sourceOf(part.source);
          if (!def) continue; // the app no longer has it
          const picks: Record<string, string[]> = {};
          let nothing = false;
          for (const [key, values] of Object.entries(part.picks)) {
            if (!values.length) continue;
            const field = def.fields && Object.hasOwn(def.fields, key) ? def.fields[key] : undefined;
            const offered = new Set(field ? (await field.choices(owner, orgId)).map((c) => c.value) : []);
            const still = values.filter((v) => offered.has(v));
            if (!still.length) nothing = true;
            picks[key] = still;
          }
          if (nothing) continue;
          const details = Object.entries(def.details ?? {}).flatMap(([key, d]) => ((part.details ? part.details.includes(key) : d.initial) ? [key] : []));
          for (const e of await def.events(owner, picks, orgId, new Set(details))) if (!events.has(e.uid)) events.set(e.uid, e);
        }
        return [...events.values()];
      };
      const own = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(calendarFeed)
          .where(and(eq(calendarFeed.id, id), eq(calendarFeed.userId, call.userId), eq(calendarFeed.orgId, orgOf(call))))
          .get();
        if (!row) throw new OperationError(404, "no such link");
        return row;
      };
      const newToken = () => {
        const token = randomBytes(24).toString("base64url");
        return { tokenHash: hash(token), path: `/calendar/${token}.ics` };
      };

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const rows = db.select().from(calendarFeed).where(eq(calendarFeed.userId, userId)).all();
          return rows.length ? { calendarLinks: rows.map(toDto) } : undefined;
        },
        erase: (_call, userId) => ({ removed: db.delete(calendarFeed).where(eq(calendarFeed.userId, userId)).run().changes }),
      });

      ctx.publicRoutes((app) => {
        app.get<{ Params: { file: string } }>("/:file", async (request, reply) => {
          const token = request.params.file.replace(/\.ics$/, "");
          const row = /^[A-Za-z0-9_-]{20,100}$/.test(token)
            ? db
                .select()
                .from(calendarFeed)
                .where(eq(calendarFeed.tokenHash, hash(token)))
                .get()
            : undefined;
          // The link acts as its owner; a session id that's never unlocked, so only vault: false operations run.
          const owner = row && { userId: row.userId, sessionId: `feed:${row.id}`, ...(row.orgId ? { orgId: row.orgId } : {}) };
          if (!row || !owner || (options.ownerActive && !(await options.ownerActive(row.userId))) || !(await mayHave(owner, row.orgId)))
            return reply.code(404).send("Not found");
          db.update(calendarFeed).set({ lastUsedAt: now() }).where(eq(calendarFeed.id, row.id)).run();
          const body = buildCalendar({
            name: row.name,
            timeZone: options.timeZoneOf(row.orgId),
            events: await eventsOf(owner, row.orgId, partsOf(row)),
            productId: options.productId,
            now: now(),
          });
          return reply.header("content-type", "text/calendar; charset=utf-8").header("cache-control", "private, max-age=300").send(body);
        });
      });

      return {
        queries: {
          mine: (call) =>
            db
              .select()
              .from(calendarFeed)
              .where(and(eq(calendarFeed.userId, call.userId), eq(calendarFeed.orgId, orgOf(call))))
              .orderBy(asc(calendarFeed.id))
              .all()
              .map(toDto),
          sources: async (call, { language = "en" }) => {
            const orgId = orgOf(call);
            if (!(await mayHave(call, orgId))) return [];
            return Promise.all(
              Object.entries(options.sources).map(async ([source, def]) => ({
                source,
                label: say(def.label, language),
                fields: await Promise.all(
                  Object.entries(def.fields ?? {}).map(async ([key, f]) => ({
                    key,
                    label: say(f.label, language),
                    all: say(f.all, language),
                    choices: (await f.choices(call, orgId)).map((c) => ({ value: c.value, label: say(c.label, language), archived: !!c.archived })),
                    initial: [...(f.initial ?? [])],
                  })),
                ),
                details: Object.entries(def.details ?? {}).map(([key, d]) => ({ key, label: say(d.label, language), initial: !!d.initial })),
              })),
            );
          },
          preview: async (call, { parts }) => {
            const orgId = orgOf(call);
            const events = (await mayHave(call, orgId)) ? await eventsOf(call, orgId, parts) : [];
            const today = todayIn(options.timeZoneOf(orgId), now());
            const next = events
              .filter((e) => e.date >= today && !e.cancelled)
              .map((e) => ({ date: e.date, time: "time" in e ? e.time : null, summary: e.summary, description: e.description ?? null, url: e.url ?? null }))
              .sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`))
              .slice(0, 5);
            return { count: events.length, next };
          },
        },
        commands: {
          create: async (call, { name, parts }) => {
            const orgId = orgOf(call);
            if (!(await mayHave(call, orgId))) throw new OperationError(404, "not found");
            const has = db.$count(calendarFeed, and(eq(calendarFeed.userId, call.userId), eq(calendarFeed.orgId, orgId)));
            if ((await has) >= MAX_FEEDS) throw new OperationError(409, `at most ${MAX_FEEDS} links`);
            const { tokenHash, path } = newToken();
            const values = { orgId, userId: call.userId, name, parts: JSON.stringify(await checked(call, orgId, parts)), tokenHash, createdAt: now() };
            const row = db.insert(calendarFeed).values(values).returning().get();
            await ctx.emit(call, "changed", {});
            return { feed: toDto(row), path };
          },
          update: async (call, { id, name, parts }) => {
            const before = own(call, id);
            const row = db
              .update(calendarFeed)
              .set({
                name: name ?? before.name,
                parts: parts ? JSON.stringify(await checked(call, before.orgId, parts, partsOf(before))) : before.parts,
              })
              .where(eq(calendarFeed.id, id))
              .returning()
              .get()!;
            await ctx.emit(call, "changed", {});
            return toDto(row);
          },
          renew: async (call, { id }) => {
            own(call, id);
            const { tokenHash, path } = newToken();
            const row = db.update(calendarFeed).set({ tokenHash, lastUsedAt: null }).where(eq(calendarFeed.id, id)).returning().get()!;
            await ctx.emit(call, "changed", {});
            return { feed: toDto(row), path };
          },
          revoke: async (call, { id }) => {
            const revoked =
              db
                .delete(calendarFeed)
                .where(and(eq(calendarFeed.id, id), eq(calendarFeed.userId, call.userId)))
                .run().changes > 0;
            if (revoked) await ctx.emit(call, "changed", {});
            return { revoked };
          },
        },
      };
    },
  });
}
