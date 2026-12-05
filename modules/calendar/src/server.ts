import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, eq } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { calendarContract, type Feed } from "./contract.js";
import { buildCalendar, type IcsEvent } from "./ics.js";
import * as schema from "./schema.js";

export { buildCalendar, type IcsEvent } from "./ics.js";

const { calendarFeed } = schema;
type Row = typeof calendarFeed.$inferSelect;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface FeedKind {
  label: string;
  needsParam?: boolean;
  /** Whether `owner` may have this feed (e.g. can see that course). Checked on create and on every fetch. */
  allowed?: (owner: Caller, param: string, orgId: number) => boolean | Promise<boolean>;
  /** The feed's name in the calendar app. */
  name: (owner: Caller, param: string, orgId: number) => string | Promise<string>;
  /** The events, computed as the owner (call other modules with `owner`, so IAM applies). */
  events: (owner: Caller, param: string, orgId: number) => readonly IcsEvent[] | Promise<readonly IcsEvent[]>;
}

export interface CalendarOptions extends ModuleOptions {
  kinds: Readonly<Record<string, FeedKind>>;
  /** The time zone wall-clock times are in, per org. */
  timeZoneOf: (orgId: number) => string;
  /** Owners whose feeds stop working (disabled or erased accounts). */
  ownerActive?: (userId: number) => boolean | Promise<boolean>;
  productId?: string;
}

export function createCalendarServer(options: CalendarOptions) {
  const { orgOf, now } = resolveOptions(options);
  return defineServerModule({
    contract: calendarContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const kindOf = (kind: string) => {
        const k = options.kinds[kind];
        if (!k) throw new OperationError(400, `unknown feed kind "${kind}"`);
        return k;
      };
      const toDto = async (r: Row): Promise<Feed> => {
        const owner = { userId: r.userId, sessionId: `feed:${r.id}` };
        const k = options.kinds[r.kind];
        return {
          id: r.id,
          kind: r.kind,
          param: r.param,
          label: k ? await k.name(owner, r.param, r.orgId) : r.kind,
          createdAt: iso(r.createdAt),
          lastUsedAt: isoOrNull(r.lastUsedAt),
        };
      };

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: calendarFeed.id }).from(calendarFeed).where(eq(calendarFeed.userId, userId)).all().length;
          return n ? { calendarFeeds: n } : undefined;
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
          const kind = row && options.kinds[row.kind];
          // The feed acts as its owner; a session id that's never unlocked, so only vault: false operations run.
          const owner = row && { userId: row.userId, sessionId: `feed:${row.id}` };
          if (
            !row ||
            !kind ||
            !owner ||
            (options.ownerActive && !(await options.ownerActive(row.userId))) ||
            (kind.allowed && !(await kind.allowed(owner, row.param, row.orgId)))
          ) {
            return reply.code(404).send("Not found");
          }
          db.update(calendarFeed).set({ lastUsedAt: now() }).where(eq(calendarFeed.id, row.id)).run();
          const body = buildCalendar({
            name: await kind.name(owner, row.param, row.orgId),
            timeZone: options.timeZoneOf(row.orgId),
            events: await kind.events(owner, row.param, row.orgId),
            productId: options.productId,
            now: now(),
          });
          return reply.header("content-type", "text/calendar; charset=utf-8").header("cache-control", "private, max-age=300").send(body);
        });
      });

      return {
        queries: {
          mine: async (call) =>
            Promise.all(
              db
                .select()
                .from(calendarFeed)
                .where(and(eq(calendarFeed.userId, call.userId), eq(calendarFeed.orgId, orgOf(call))))
                .all()
                .map(toDto),
            ),
          kinds: () => Object.entries(options.kinds).map(([kind, k]) => ({ kind, label: k.label, needsParam: !!k.needsParam })),
        },
        commands: {
          create: async (call, { kind, param = "" }) => {
            const k = kindOf(kind);
            if (k.needsParam && !param) throw new OperationError(400, "this feed needs a choice");
            const orgId = orgOf(call);
            if (k.allowed && !(await k.allowed(call, param, orgId))) throw new OperationError(404, "not found");
            const token = randomBytes(24).toString("base64url");
            const row = db
              .insert(calendarFeed)
              .values({ orgId, userId: call.userId, kind, param, tokenHash: hash(token), createdAt: now() })
              .returning()
              .get();
            await ctx.emit(call, "changed", {});
            return { feed: await toDto(row), path: `/calendar/${token}.ics` };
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
