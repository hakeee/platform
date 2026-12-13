import { OperationError, type AnyContract, type Client } from "@hakeee/module-host";
import { defineServerModule, type CallContext, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import type { Label } from "@hakeee/module-kit/automation";
import type { KnobInfo } from "@hakeee/module-kit/knobs";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { and, desc, eq, gte, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { attuneContract, type AttuneState, type Item, type Reason, type Target } from "./contract.js";
import { activeDays, addDays, choiceKey, commandKey, dayOf, detect, emptySignals, merge, pageKey, topPlaces, type CountIn, type Signals } from "./detect.js";
import * as schema from "./schema.js";

const { attunePerson, attuneItem } = schema;
type ItemRow = typeof attuneItem.$inferSelect;
type PersonRow = typeof attunePerson.$inferSelect;
type Ctx = "attune.person.data" | "attune.item.payload";
const L = (en: string, cs: string): Label => ({ en, cs });
const DAY = 86_400_000;

/** What an item holds encrypted. */
interface Payload {
  subject: string;
  target: Target;
  when: { weekday: number; part: number } | null;
  reason: Reason | null;
}

export interface AttuneOptions extends ModuleOptions {
  /**
   * Where pins and suggestions show, in order; suggestions go to the first. Default `["home"]`. Pages render
   * them with `Suggestion`, `Pinned` and `ResumeCard`.
   */
  surfaces?: readonly string[];
  /** Modules with knobs (`queries: { knobs: knobsQuery }`, `@hakeee/module-kit/knobs`): their defaults may be set per person. */
  knobs?: readonly AnyContract[];
  limits?: {
    /** New suggestions per person in any 7 days. Default 3. */
    perWeek?: number;
    /** Days of use before the first suggestion. Default 7. */
    learnDays?: number;
    /** "Not now" waits this many days, doubling each time. Default 7. */
    laterDays?: number;
    /** An undone change isn't suggested again for this many days. Default 90. */
    undoneDays?: number;
  };
}

export function createAttuneServer(options: AttuneOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const surfaces = options.surfaces?.length ? options.surfaces : ["home"];
  for (const s of surfaces) if (!/^[a-z][a-z0-9-]*$/.test(s)) throw new Error(`attune: surface "${s}" must be lowercase letters, digits and dashes`);
  const home = surfaces[0]!;
  const knobSources = options.knobs ?? [];
  for (const c of knobSources) if (!("knobs" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`knob source "${c.id}" has no knobs query`);
  const limits = { perWeek: 3, learnDays: 7, laterDays: 7, undoneDays: 90, ...options.limits };

  return defineServerModule({
    contract: attuneContract,
    requires: [...new Set(knobSources)],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      type Vaulted = CallContext & { vault: { encryptString(c: Ctx, s: string): Buffer; decryptString(c: Ctx, b: Buffer): string } };
      const v = (call: CallContext) => call as Vaulted;

      const personOf = (call: Caller): PersonRow | undefined =>
        db
          .select()
          .from(attunePerson)
          .where(and(eq(attunePerson.orgId, orgOf(call)), eq(attunePerson.userId, call.userId)))
          .get();
      const ensurePerson = (call: Caller): PersonRow =>
        personOf(call) ??
        db
          .insert(attunePerson)
          .values({ orgId: orgOf(call), userId: call.userId, updatedAt: now() })
          .returning()
          .get();
      const signalsOf = (call: CallContext, row: PersonRow | undefined): Signals =>
        row?.data ? (JSON.parse(v(call).vault.decryptString("attune.person.data", row.data)) as Signals) : emptySignals();

      const itemsOf = (call: Caller) =>
        db
          .select()
          .from(attuneItem)
          .where(and(eq(attuneItem.orgId, orgOf(call)), eq(attuneItem.userId, call.userId)))
          .orderBy(desc(attuneItem.createdAt), desc(attuneItem.id))
          .all();
      const payloadOf = (call: CallContext, r: ItemRow) => JSON.parse(v(call).vault.decryptString("attune.item.payload", r.payload)) as Payload;
      const toDto = (r: ItemRow, p: Payload): Item => ({
        id: r.id,
        surface: r.surface,
        status: r.status,
        origin: r.origin,
        target: p.target,
        when: p.when,
        reason: p.reason,
        createdAt: iso(r.createdAt),
        decidedAt: isoOrNull(r.decidedAt),
      });
      const itemFor = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(attuneItem)
          .where(and(eq(attuneItem.id, id), eq(attuneItem.orgId, orgOf(call)), eq(attuneItem.userId, call.userId)))
          .get();
        if (!row) throw new OperationError(404, "no such change");
        return row;
      };
      const reread = (call: CallContext, id: number) => {
        const row = itemFor(call, id);
        return toDto(row, payloadOf(call, row));
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      const use = ctx.use as unknown as (c: AnyContract) => Client<AnyContract>;
      const knobCatalog = async (call: Caller, language = "en") => {
        const out: (KnobInfo & { contractId: string })[] = [];
        for (const c of knobSources) {
          try {
            const knobs = (await (use(c).queries as Record<string, (call: Caller, input: object) => Promise<KnobInfo[]>>).knobs!(call, { language })) ?? [];
            out.push(...knobs.map((k) => ({ ...k, contractId: c.id })));
          } catch {
            // A source the caller may not ask, or one that fails, just offers no knobs.
          }
        }
        return out;
      };

      /** Suggests the best habit there's evidence for, within the limits. At most one per call. */
      const suggest = async (call: CallContext, signals: Signals, nav: readonly string[], today: string): Promise<boolean> => {
        const days = [...activeDays(signals)].sort();
        if (!days.length || days[0]! > addDays(today, -limits.learnDays)) return false;
        const t = now();
        const rows = itemsOf(call);
        if (rows.some((r) => r.status === "proposed" && r.surface === home)) return false;
        if (rows.filter((r) => r.origin === "suggested" && (r.proposedAt ?? 0) >= t - 7 * DAY).length >= limits.perWeek) return false;

        const items = rows.map((r) => ({ row: r, payload: payloadOf(call, r) }));
        const inPlace = items.filter((i) => i.row.status === "accepted");
        const pinned = new Set(inPlace.flatMap((i) => (i.payload.target.kind === "pin" ? [i.payload.target.place.href] : [])));
        const knobValue = new Map(
          inPlace.flatMap((i) =>
            i.payload.target.kind === "knob" ? [[`${i.payload.target.contractId}.${i.payload.target.key}`, i.payload.target.value]] : [],
          ),
        );
        const knobs = (await knobCatalog(call)).map((k) => ({
          contractId: k.contractId,
          key: k.key,
          values: k.choices.map((c) => c.value),
          current: knobValue.get(`${k.contractId}.${k.key}`) ?? k.default,
        }));
        const bySubject = new Map(items.map((i) => [i.payload.subject, i]));

        for (const c of detect(signals, { today, nav, knobs })) {
          if (c.target.kind === "pin" && pinned.has(c.target.place.href)) continue;
          const payload: Payload = { subject: c.subject, target: c.target, when: c.when, reason: c.reason };
          const sealed = v(call).vault.encryptString("attune.item.payload", JSON.stringify(payload));
          const existing = bySubject.get(c.subject)?.row;
          if (!existing) {
            db.insert(attuneItem)
              .values({
                orgId: orgOf(call),
                userId: call.userId,
                kind: c.target.kind,
                surface: home,
                status: "proposed",
                origin: "suggested",
                payload: sealed,
                createdAt: t,
                proposedAt: t,
              })
              .run();
            return true;
          }
          const again =
            (existing.status === "later" && (existing.notBefore ?? 0) <= t) ||
            (existing.status === "undone" && (existing.decidedAt ?? 0) <= t - limits.undoneDays * DAY);
          if (!again) continue;
          db.update(attuneItem).set({ status: "proposed", payload: sealed, proposedAt: t, surface: home }).where(eq(attuneItem.id, existing.id)).run();
          return true;
        }
        return false;
      };

      const metricRows = (
        call: Caller,
        column: typeof attuneItem.acceptedAt | typeof attuneItem.decidedAt,
        from: string,
        to: string,
        statuses: ItemRow["status"][],
      ) =>
        db
          .select()
          .from(attuneItem)
          .where(
            and(
              eq(attuneItem.orgId, orgOf(call)),
              eq(attuneItem.userId, call.userId),
              eq(attuneItem.origin, "suggested"),
              inArray(attuneItem.status, statuses),
              isNotNull(column),
              gte(column, Date.parse(`${from}T00:00:00Z`)),
              lte(column, Date.parse(`${to}T00:00:00Z`) + DAY - 1),
            ),
          )
          .all()
          .map((r) => ({ date: dayOf((column === attuneItem.acceptedAt ? r.acceptedAt : r.decidedAt)!), value: 1 }));
      const metrics = defineMetrics<Caller>(
        {
          accepted: {
            label: L("Suggestions accepted", "Přijaté návrhy"),
            unit: "count",
            points: (call, from, to) => metricRows(call, attuneItem.acceptedAt, from, to, ["accepted", "undone"]),
          },
          undone: {
            label: L("Suggestions undone", "Vrácené návrhy"),
            unit: "count",
            help: L("Accepted, then taken back: a sign a suggestion missed.", "Přijaté a pak vrácené: návrh nesedl."),
            points: (call, from, to) => metricRows(call, attuneItem.decidedAt, from, to, ["undone"]),
          },
          declined: {
            label: L("Suggestions declined", "Odmítnuté návrhy"),
            unit: "count",
            points: (call, from, to) => metricRows(call, attuneItem.decidedAt, from, to, ["later", "never"]),
          },
          inPlace: {
            label: L("Changes in place", "Platné změny"),
            unit: "count",
            current: (call) =>
              db
                .select()
                .from(attuneItem)
                .where(and(eq(attuneItem.orgId, orgOf(call)), eq(attuneItem.userId, call.userId), eq(attuneItem.status, "accepted")))
                .all().length,
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      ctx.privacy.handle("user", {
        export: (call, userId) => {
          const people = db.select().from(attunePerson).where(eq(attunePerson.userId, userId)).all();
          const items = db.select().from(attuneItem).where(eq(attuneItem.userId, userId)).all();
          if (!people.length && !items.length) return undefined;
          // Encrypted with the person's vault: readable only when they export their own data, unlocked.
          const own = call.vault && call.userId === userId;
          return {
            paused: people.some((p) => p.paused),
            changes: own
              ? items.map((r) => ({ ...toDto(r, JSON.parse(call.vault!.decryptString("attune.item.payload", r.payload)) as Payload), orgId: r.orgId }))
              : items.length,
            learned: own
              ? people.flatMap((p) => (p.data ? [{ orgId: p.orgId, ...(JSON.parse(call.vault!.decryptString("attune.person.data", p.data)) as object) }] : []))
              : "encrypted with the person's vault",
          };
        },
        erase: (_call, userId) => ({
          removed:
            db.delete(attuneItem).where(eq(attuneItem.userId, userId)).run().changes +
            db.delete(attunePerson).where(eq(attunePerson.userId, userId)).run().changes,
        }),
      });

      return {
        queries: {
          state: (call): AttuneState => {
            const person = personOf(call);
            const t = now();
            const items = itemsOf(call)
              .filter((r) => r.status === "accepted" || r.status === "proposed")
              .map((r) => ({ row: r, dto: toDto(r, payloadOf(call, r)) }));
            const open = new Map<string, Item>();
            for (const i of items) if (i.row.status === "proposed" && (i.row.notBefore ?? 0) <= t && !open.has(i.row.surface)) open.set(i.row.surface, i.dto);
            const accepted = items.filter((i) => i.row.status === "accepted").map((i) => i.dto);
            const knobs = new Map<string, { contractId: string; key: string; value: string }>();
            // Newest first: the latest accepted value of a knob wins.
            for (const i of accepted)
              if (i.target.kind === "knob" && !knobs.has(`${i.target.contractId}.${i.target.key}`))
                knobs.set(`${i.target.contractId}.${i.target.key}`, { contractId: i.target.contractId, key: i.target.key, value: i.target.value });
            return {
              paused: person?.paused ?? false,
              open: [...open.values()],
              pins: accepted.filter((i) => i.target.kind === "pin"),
              hidden: accepted.flatMap((i) => (i.target.kind === "hide" ? [i.target.href] : [])),
              knobs: [...knobs.values()],
              recent: signalsOf(call, person).recent,
            };
          },
          learned: (call) => {
            const person = personOf(call);
            const signals = signalsOf(call, person);
            const days = [...activeDays(signals)].sort();
            return {
              paused: person?.paused ?? false,
              since: person?.firstDay ?? null,
              activeDays: days.length,
              places: topPlaces(signals, dayOf(now())),
              items: itemsOf(call).map((r) => toDto(r, payloadOf(call, r))),
            };
          },
          knobCatalog: (call, { language }) => knobCatalog(call, language),
          metrics: metrics.catalog,
          measure: metrics.measure,
        },
        commands: {
          record: async (call, input) => {
            const person = ensurePerson(call);
            if (person.paused) return { suggested: false };
            const counts: CountIn[] = [];
            for (const c of input.counts) {
              if (c.kind === "page") {
                if (!c.place) throw new OperationError(400, "a page count needs its place");
                counts.push({ day: c.day, part: c.part, key: pageKey(c.place.href), count: c.count, place: c.place });
              } else {
                const m =
                  c.kind === "command"
                    ? /^([A-Za-z][\w-]*)\.([A-Za-z]\w*)$/.exec(c.ref ?? "")
                    : /^([A-Za-z][\w-]*)\.([A-Za-z]\w*)=(.{1,60})$/.exec(c.ref ?? "");
                if (!m) throw new OperationError(400, `a ${c.kind} count needs its ref`);
                counts.push({
                  day: c.day,
                  part: c.part,
                  key: c.kind === "command" ? commandKey(m[1]!, m[2]!) : choiceKey(m[1]!, m[2]!, m[3]!),
                  count: c.count,
                });
              }
            }
            const signals = merge(signalsOf(call, person), counts, input.places, input.today);
            const first = [...activeDays(signals)].sort()[0] ?? null;
            db.update(attunePerson)
              .set({ data: v(call).vault.encryptString("attune.person.data", JSON.stringify(signals)), firstDay: first, updatedAt: now() })
              .where(eq(attunePerson.id, person.id))
              .run();
            const suggested = await suggest(call, signals, input.nav, input.today);
            if (suggested) changed(call);
            return { suggested };
          },
          decide: (call, { id, decision }) => {
            const row = itemFor(call, id);
            if (row.status !== "proposed") throw new OperationError(409, "that isn't waiting for a decision");
            const t = now();
            if (decision === "accept") {
              const payload = payloadOf(call, row);
              // A knob has one value: accepting another undoes the one before.
              if (payload.target.kind === "knob") {
                const target = payload.target;
                for (const other of itemsOf(call).filter((r) => r.status === "accepted" && r.kind === "knob" && r.id !== id)) {
                  const p = payloadOf(call, other).target;
                  if (p.kind === "knob" && p.contractId === target.contractId && p.key === target.key)
                    db.update(attuneItem).set({ status: "undone", decidedAt: t }).where(eq(attuneItem.id, other.id)).run();
                }
              }
              db.update(attuneItem).set({ status: "accepted", decidedAt: t, acceptedAt: t }).where(eq(attuneItem.id, id)).run();
            } else if (decision === "later") {
              db.update(attuneItem)
                .set({ status: "later", decidedAt: t, snoozes: row.snoozes + 1, notBefore: t + limits.laterDays * DAY * 2 ** row.snoozes })
                .where(eq(attuneItem.id, id))
                .run();
            } else {
              db.update(attuneItem).set({ status: "never", decidedAt: t }).where(eq(attuneItem.id, id)).run();
            }
            changed(call);
            return reread(call, id);
          },
          undo: (call, { id }) => {
            const row = itemFor(call, id);
            if (row.status !== "accepted") throw new OperationError(409, "only a change in place can be undone");
            db.update(attuneItem).set({ status: "undone", decidedAt: now() }).where(eq(attuneItem.id, id)).run();
            changed(call);
            return reread(call, id);
          },
          reconsider: (call, { id }) => {
            const row = itemFor(call, id);
            if (row.status !== "never" && row.status !== "undone") throw new OperationError(409, "only a declined or undone suggestion can be reconsidered");
            if (row.origin !== "suggested") throw new OperationError(409, "pin it again instead");
            db.update(attuneItem).set({ status: "later", snoozes: 0, notBefore: now(), decidedAt: now() }).where(eq(attuneItem.id, id)).run();
            changed(call);
            return reread(call, id);
          },
          pin: (call, { surface = home, place }) => {
            if (!surfaces.includes(surface)) throw new OperationError(400, `no surface "${surface}"`);
            const existing = itemsOf(call)
              .filter((r) => r.kind === "pin" && r.surface === surface && r.status === "accepted")
              .find((r) => {
                const t = payloadOf(call, r).target;
                return t.kind === "pin" && t.place.href === place.href;
              });
            if (existing) return reread(call, existing.id);
            const payload: Payload = { subject: `pin:${place.href}`, target: { kind: "pin", place }, when: null, reason: null };
            const t = now();
            const row = db
              .insert(attuneItem)
              .values({
                orgId: orgOf(call),
                userId: call.userId,
                kind: "pin",
                surface,
                status: "accepted",
                origin: "manual",
                payload: v(call).vault.encryptString("attune.item.payload", JSON.stringify(payload)),
                createdAt: t,
                decidedAt: t,
                acceptedAt: t,
              })
              .returning()
              .get();
            changed(call);
            return toDto(row, payload);
          },
          setPaused: (call, { paused }) => {
            const person = ensurePerson(call);
            db.update(attunePerson).set({ paused, updatedAt: now() }).where(eq(attunePerson.id, person.id)).run();
            changed(call);
            return { paused };
          },
          forget: (call, { everything }) => {
            const mine = and(eq(attuneItem.orgId, orgOf(call)), eq(attuneItem.userId, call.userId));
            const removed = db
              .delete(attuneItem)
              .where(everything ? mine : and(mine, ne(attuneItem.status, "accepted")))
              .run().changes;
            db.update(attunePerson)
              .set({ data: null, firstDay: null, updatedAt: now() })
              .where(and(eq(attunePerson.orgId, orgOf(call)), eq(attunePerson.userId, call.userId)))
              .run();
            changed(call);
            return { removed };
          },
        },
      };
    },
  });
}
