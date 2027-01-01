import { OperationError, type AnyContract } from "@hakeee/module-host";
import { JobDeferredError, defineServerModule, type CallContext, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { say as sayLabel, type Label } from "@hakeee/module-kit/automation";
import type { FormField } from "@hakeee/module-kit/forms";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import type { SuggestionInfo } from "@hakeee/module-kit/suggestions";
import { and, desc, eq, gte, inArray, isNotNull, lte, ne } from "drizzle-orm";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { appOf, BRIDGE_OPS, bundleDto, existingLists, grantsFor, statementsFor, tierOf, type Bundle, type Grant, type Piece } from "./bundle.js";
import { prototypesContract, type Prototype, type PrototypeSettings, type PrototypeSummary, type Reminder, type Share, type Template } from "./contract.js";
import {
  askPrompt,
  bundlePrompt,
  checkOwnUrl,
  codePrompt,
  estimateTokens,
  generateChecked,
  lastDue,
  ownModel,
  SketchError,
  themesDto,
  themesPrompt,
  validTimeZone,
  type ExistingList,
  type Habit,
  type ModelPurpose,
  type PrototypeModel,
  type Use,
} from "./generate.js";
import * as schema from "./schema.js";

export { ownModel, providerModel, type ModelPurpose, type ModelRequest, type ModelResult, type PrototypeModel, type Use } from "./generate.js";

const {
  prototypesPrototype: P,
  prototypesData,
  prototypesReminder,
  prototypesActivity,
  prototypesSettings,
  prototypesUsage,
  prototypesShare,
  prototypesTemplate,
} = schema;
type Row = typeof P.$inferSelect;
type Ctx = "prototypes.payload" | "prototypes.data" | "prototypes.reminder" | "prototypes.key";
const DAY = 86_400_000;
const L = (en: string, cs: string): Label => ({ en, cs });
const say = (label: Label, language: string, vars: Record<string, string | number> = {}) =>
  sayLabel(label, language).replace(/\{(\w+)\}/g, (_: string, k: string) => String(vars[k] ?? ""));
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** What a prototype holds encrypted. */
interface Payload {
  bundle: Bundle | null;
  /** The ideas it came from, or what was asked for. */
  ideas: string[];
  /** `lists`: the names of the lists that may go along (the person ticked them); absent, all. `ideas: false`: none of the ideas. */
  request?: {
    text?: string;
    ideaIds?: number[];
    language: string;
    purpose: "bundle" | "code";
    lists?: string[];
    ideas?: boolean;
    /** The person saw what goes along to a model off this machine, and said yes. */
    cloud?: boolean;
  };
  error?: string;
}
/** What installing made. `created`: lists it made itself (the only ones it may ever remove). */
interface Installed {
  lists?: Record<string, number>;
  created?: string[];
  pinItemId?: number;
}

interface CollectionInfo {
  id: number;
  name: string;
  fields: FormField[];
  entries: number;
  lastAddedAt: string | null;
}
interface EntryInfo {
  id: number;
  collectionId: number;
  values: Record<string, unknown>;
  createdAt: string;
}
type CollectionsOps = {
  queries: {
    list(call: Caller, input: object): Promise<CollectionInfo[]>;
    get(call: Caller, input: { id: number }): Promise<CollectionInfo>;
    entries(call: Caller, input: { collectionId: number; limit?: number }): Promise<EntryInfo[]>;
  };
  commands: {
    create(call: Caller, input: { name: string; fields: FormField[] }): Promise<CollectionInfo>;
    update(call: Caller, input: { id: number; fields: FormField[] }): Promise<CollectionInfo>;
    remove(call: Caller, input: { id: number }): Promise<{ removed: number }>;
    add(call: Caller, input: { collectionId: number; values: Record<string, unknown> }): Promise<EntryInfo>;
    edit(call: Caller, input: { id: number; values: Record<string, unknown> }): Promise<EntryInfo>;
    removeEntry(call: Caller, input: { id: number }): Promise<{ removed: boolean }>;
  };
};
type AttuneOps = {
  queries: { learned(call: Caller, input: object): Promise<{ places: { contractId: string; page: string; days: number }[] }> };
  commands: {
    pin(
      call: Caller,
      input: { place: { href: string; contractId: string; page: string }; when: { weekday: number; part: number } | null },
    ): Promise<{ id: number }>;
    undo(call: Caller, input: { id: number }): Promise<unknown>;
    note(call: Caller, input: { contractId: string; key: string; title: string; why: string; href?: string }): Promise<unknown>;
    drop(call: Caller, input: { contractId: string; key: string }): Promise<unknown>;
  };
};
type IdeasOps = {
  queries: {
    list(call: Caller, input: { status?: "open"; kind?: string; limit?: number }): Promise<{ id: number; kind: string; text: string }[]>;
    get(call: Caller, input: { ids: number[] }): Promise<{ id: number; kind: string; text: string }[]>;
  };
};

export interface PrototypesOptions extends ModuleOptions {
  /** The app's model, for sketches and questions. People may bring their own (settings); without either, only templates. */
  model?: PrototypeModel;
  /**
   * Another model for one person and purpose (a model they reach through the app, chosen in its settings), or
   * undefined for the app's. Asked after their own provider and before `model`. Never asked for what runs by itself:
   * the daily scan of their ideas (`themes`) and the sketch it starts stay on the app's model.
   */
  modelFor?(call: Caller, purpose: Exclude<ModelPurpose, "themes">, about: { prototypeId?: number }): PrototypeModel | undefined;
  /** Contracts the app's model calls (its ai module), handed to `model.generate` as `use`. */
  uses?: readonly AnyContract[];
  /** The collections module's contract: lists, quick adds, charts, and what code may read and add to. */
  collections?: AnyContract;
  /** The attune module's contract: pins, habits for sketches, and installed prototypes on its learned page with undo. */
  attune?: AnyContract;
  /** Where ideas come from (the capture module's contract) and which of its kinds are ideas. Sketches are suggested from `min` (3) on one theme. */
  ideas?: { source: AnyContract; kinds: readonly string[]; min?: number };
  /** Sends a due reminder outside the app (push, email), as the person. It shows in the app (`DueReminders`) either way. */
  notify?: (call: Caller, message: { title: string; body: string; href: string }) => Promise<void> | void;
  /** Where people's own providers may be (hosts). Default: any `https://` host off this machine and the private network. */
  ownHosts?: readonly string[];
  /** For tests: what the own provider is fetched with. */
  fetch?: typeof fetch;
  /**
   * What to offer for prototypes that proved themselves: "share this with others?" (`others`, the default), "make it
   * part of the app?" (`app`, for an app with one person, who's also its owner: it leads to graduation), or nothing.
   */
  sharing?: "others" | "app" | false;
  /** Where unexpected failures are logged (a sketch that broke, not one the model couldn't fit). Default console.error. */
  logError?: (error: unknown, message: string) => void;
  limits?: {
    /** Days installed, and still used in the last week, before "share this?". Default 28. */
    provenDays?: number;
    /** Days without use before "remove this?". Default 30. */
    idleDays?: number;
    /** Entries a prompt sends along at most. Default 100. */
    askEntries?: number;
  };
}

export function createPrototypesServer(options: PrototypesOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const limits = { provenDays: 28, idleDays: 30, askEntries: 100, ...options.limits };
  const minIdeas = options.ideas?.min ?? 3;
  const sharing = options.sharing ?? "others";
  const logError = options.logError ?? ((error: unknown, message: string) => console.error(message, error));
  for (const [name, c, op] of [
    ["collections", options.collections, "entries"],
    ["attune", options.attune, "note"],
    ["ideas.source", options.ideas?.source, "list"],
  ] as const) {
    if (c && !(op in { ...(c as { queries?: object }).queries, ...(c as { commands?: object }).commands }))
      throw new Error(`prototypes: ${name} "${c.id}" has no ${op} operation`);
  }
  const requires = [...new Set([...(options.uses ?? []), options.collections, options.attune, options.ideas?.source].filter((c): c is AnyContract => !!c))];

  return defineServerModule({
    contract: prototypesContract,
    requires,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    jobs: {
      sketch: z.object({ id: z.number() }),
      scan: z.object({}),
      remind: z.object({}),
    },
    schedules: {
      daily: { job: "scan", everyMs: DAY },
      reminders: { job: "remind", everyMs: 15 * 60_000 },
    },
    implement: (ctx) => {
      const { db } = ctx;
      type Vaulted = CallContext & { vault: { encryptString(c: Ctx, s: string): Buffer; decryptString(c: Ctx, b: Buffer): string } };
      const v = (call: CallContext) => (call as Vaulted).vault;
      const use = ctx.use as unknown as Use;
      const collections = () => {
        if (!options.collections) throw new OperationError(409, "this app has no lists (collections) for prototypes");
        return use(options.collections) as unknown as CollectionsOps;
      };
      const attune = () => (options.attune ? (use(options.attune) as unknown as AttuneOps) : undefined);
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
      /** A plain caller, without the vault scope: what's passed to other modules. */
      const plain = (call: Caller): Caller => ({
        userId: call.userId,
        sessionId: call.sessionId,
        ...(call.orgId === undefined ? {} : { orgId: call.orgId }),
        ...(call.auth ? { auth: call.auth } : {}),
      });

      const mine = (call: Caller) => and(eq(P.orgId, orgOf(call)), eq(P.userId, call.userId));
      const rowFor = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(P)
          .where(and(mine(call), eq(P.id, id)))
          .get();
        if (!row || row.status === "discarded") throw new OperationError(404, "no such prototype");
        return row;
      };
      const payloadOf = (call: CallContext, r: Row) => JSON.parse(v(call).decryptString("prototypes.payload", r.payload)) as Payload;
      const seal = (call: CallContext, p: Payload) => v(call).encryptString("prototypes.payload", JSON.stringify(p));
      const installedOf = (r: Row) => json<Installed>(r.installed, {});
      const grantsOf = (r: Row) => json<Grant[]>(r.grants, []);
      const summary = (r: Row, p: Payload): PrototypeSummary => ({
        id: r.id,
        title: p.bundle?.title ?? (p.ideas[0] ?? "").slice(0, 80),
        description: p.bundle?.description ?? "",
        status: r.status,
        tier: r.tier,
        origin: r.origin,
        replacesId: r.replacesId,
        error: p.error ?? null,
        createdAt: iso(r.createdAt),
        installedAt: isoOrNull(r.installedAt),
        lastUsedAt: isoOrNull(r.lastUsedAt),
      });
      const shareOf = (r: Row) =>
        db
          .select()
          .from(prototypesShare)
          .where(and(eq(prototypesShare.prototypeId, r.id), eq(prototypesShare.orgId, r.orgId)))
          .orderBy(desc(prototypesShare.id))
          .get();
      const full = (call: CallContext, r: Row): Prototype => {
        const p = payloadOf(call, r);
        const share = shareOf(r);
        return {
          ...summary(r, p),
          bundle: p.bundle,
          ideas: p.ideas,
          lists: installedOf(r).lists ?? {},
          grants: grantsOf(r),
          codeHash: r.codeHash,
          usedDays: r.usedDays,
          share: share ? { id: share.id, status: share.status, note: share.note } : null,
        };
      };

      // --- models, budgets, usage --------------------------------------------------------

      const settingsRow = (call: Caller) =>
        db
          .select()
          .from(prototypesSettings)
          .where(and(eq(prototypesSettings.orgId, orgOf(call)), eq(prototypesSettings.userId, call.userId)))
          .get();
      const month = () => new Date(now()).toISOString().slice(0, 7);
      const usageRow = (call: Caller) =>
        db
          .select()
          .from(prototypesUsage)
          .where(and(eq(prototypesUsage.orgId, orgOf(call)), eq(prototypesUsage.userId, call.userId), eq(prototypesUsage.month, month())))
          .get();
      const addUsage = (call: Caller, tokens: number, own: boolean) => {
        const row = usageRow(call);
        if (row)
          db.update(prototypesUsage)
            .set({ tokens: row.tokens + tokens, ownTokens: row.ownTokens + (own ? tokens : 0) })
            .where(eq(prototypesUsage.id, row.id))
            .run();
        else
          db.insert(prototypesUsage)
            .values({ orgId: orgOf(call), userId: call.userId, month: month(), tokens, ownTokens: own ? tokens : 0 })
            .run();
      };
      /**
       * The model for a purpose: the person's own (code always, everything if they said so), then the app's choice for
       * them (`modelFor`), else the app's. The theme scan runs by itself: only ever the app's own model.
       */
      const modelFor = (
        call: CallContext,
        purpose: ModelPurpose,
        about: { prototypeId?: number; auto?: boolean } = {},
      ): { model: PrototypeModel; own: boolean } => {
        // What runs by itself, the theme scan and the sketch it starts, only ever uses the app's own model: not the
        // person's own provider (even set to "everything"), not the app's choice for them. Nobody saw what it sends.
        if (purpose === "themes" || about.auto) {
          if (!options.model) throw new SketchError("there's no model to scan ideas with");
          return { model: options.model, own: false };
        }
        const s = settingsRow(call);
        const hasOwn = !!(s?.ownBaseUrl && s.ownModel);
        if (hasOwn && (purpose === "code" || s!.ownFor === "everything" || !options.model)) {
          if (s!.monthlyTokens !== null && (usageRow(call)?.ownTokens ?? 0) >= s!.monthlyTokens)
            throw new SketchError("your own model is over its monthly budget");
          const key = s!.ownKey ? v(call).decryptString("prototypes.key", s!.ownKey) : undefined;
          return { model: ownModel(s!.ownBaseUrl!, s!.ownModel!, key, options.fetch), own: true };
        }
        const chosen = options.modelFor?.(call, purpose, about.prototypeId === undefined ? {} : { prototypeId: about.prototypeId });
        if (chosen) return { model: chosen, own: false };
        if (!options.model) throw new SketchError("there's no model to sketch with: add your own in the settings");
        return { model: options.model, own: false };
      };
      /**
       * Runs a model; "down for now" defers a job instead of failing it. `approved` is what the person saw when they
       * asked: a model chosen for them (their own, or the app's choice for them) that sends off this machine needs
       * their yes to that, given in the request. The choice may have changed since (a job waits while a model is
       * down, and the route may be changed meanwhile): then nothing is sent, and they're asked to ask again.
       */
      const withModel = async <T>(
        call: CallContext,
        purpose: ModelPurpose,
        run: (m: PrototypeModel) => Promise<{ value: T; tokens: number }>,
        about: { prototypeId?: number; auto?: boolean; approved?: { cloud: boolean } } = {},
      ) => {
        const { model, own } = modelFor(call, purpose, about);
        if (about.approved && !about.approved.cloud && model.kind === "cloud" && model !== options.model)
          throw new SketchError(`it would go to ${model.name}, off this machine, and you didn't see what goes along: ask again`);
        try {
          const { value, tokens } = await run(model);
          addUsage(call, tokens, own);
          return { value, model };
        } catch (error) {
          if (model.unavailable?.(error)) throw new ModelDown();
          throw error;
        }
      };
      class ModelDown extends Error {}

      // --- what the model is told -----------------------------------------------------------

      const listsOf = async (call: Caller): Promise<ExistingList[]> => {
        if (!options.collections) return [];
        try {
          return (await collections().queries.list(plain(call), {})).map((c) => ({ id: c.id, name: c.name, fields: c.fields }));
        } catch {
          return [];
        }
      };
      const habitsOf = async (call: Caller): Promise<Habit[]> => {
        const a = attune();
        if (!a) return [];
        try {
          return (await a.queries.learned(plain(call), {})).places
            .filter((p) => p.contractId !== "prototypes")
            .slice(0, 8)
            .map((p) => ({ page: `${p.contractId} ${p.page}`, days: p.days }));
        } catch {
          return [];
        }
      };
      const ideasSource = () => (options.ideas ? (use(options.ideas.source) as unknown as IdeasOps) : undefined);
      const ideaTexts = async (call: Caller, ids: readonly number[]) => {
        const source = ideasSource();
        if (!source || !ids.length) return [];
        try {
          return (await source.queries.get(plain(call), { ids: [...ids] })).map((e) => e.text);
        } catch {
          return [];
        }
      };
      /** A bundle may name only the person's own lists. */
      const checkLists = (bundle: Bundle, lists: readonly ExistingList[]) => {
        const ids = new Set(lists.map((l) => l.id));
        const unknown = existingLists(bundle).filter((id) => !ids.has(id));
        if (unknown.length) throw new SketchError(`it named lists that aren't yours (${unknown.join(", ")})`);
      };

      /** Makes the draft for a `generating` row: a bundle, or code when asked for. */
      const sketchFor = async (call: CallContext, row: Row) => {
        const p = payloadOf(call, row);
        const request: NonNullable<Payload["request"]> = p.request ?? { language: "en", purpose: "bundle" };
        // Only what the person ticked goes along: the lists by name, the ideas or none. Unticked ideas stay with the
        // prototype (its page and later versions still show them); they're only left out of this prompt.
        const allLists = await listsOf(call);
        const lists = allLists.filter((l) => !request.lists || request.lists.includes(l.name));
        const known = p.ideas.length ? p.ideas : await ideaTexts(call, json<number[]>(row.ideaIds, []));
        const ideas = request.ideas === false ? [] : known;
        let bundle: Bundle;
        if (request.purpose === "code") {
          const prompt = codePrompt({ language: request.language, ideas, current: p.bundle, lists });
          ({ value: bundle } = await withModel(call, "code", (m) => generateChecked(m, call, use, bundleDto, { ...prompt, temperature: 0.4 }), {
            prototypeId: row.id,
            approved: { cloud: request.cloud === true },
          }));
          if (!appOf(bundle)) throw new SketchError("the model wrote no app");
        } else {
          const habits = await habitsOf(call);
          const prompt = bundlePrompt({ language: request.language, ideas, ...(request.text ? { request: request.text } : {}), lists, habits });
          ({ value: bundle } = await withModel(call, "bundle", (m) => generateChecked(m, call, use, bundleDto, prompt), {
            prototypeId: row.id,
            auto: row.origin === "suggested",
            approved: { cloud: request.cloud === true },
          }));
        }
        // Lists it may use: any of the person's own. One left unticked may still be in the sketch so far, by id.
        checkLists(bundle, allLists);
        const next: Payload = { bundle, ideas: known.length ? known : request.text ? [request.text] : [] };
        db.update(P)
          .set({ status: "draft", tier: tierOf(bundle), payload: seal(call, next) })
          .where(eq(P.id, row.id))
          .run();
      };
      const fail = (call: CallContext, row: Row, error: string) => {
        const p = payloadOf(call, row);
        db.update(P)
          .set({ status: "failed", payload: seal(call, { ...p, error }) })
          .where(eq(P.id, row.id))
          .run();
      };
      /** Runs a sketch as a job would: waits while the model is down, keeps why it failed in plain words. */
      const runSketch = async (call: CallContext, id: number) => {
        const row = db.select().from(P).where(eq(P.id, id)).get();
        if (!row || row.status !== "generating" || row.userId !== call.userId) return;
        try {
          await sketchFor(call, row);
        } catch (error) {
          if (error instanceof ModelDown) throw new JobDeferredError(60_000, "model unavailable");
          fail(
            call,
            row,
            error instanceof SketchError || error instanceof OperationError ? error.message : "the model couldn't be reached or answered strangely",
          );
          if (!(error instanceof SketchError)) logError(error, "prototypes: sketch failed");
        }
        await changed(call);
      };

      const newRow = (
        call: CallContext,
        values: { origin: Row["origin"]; payload: Payload; ideaIds?: number[]; status?: Row["status"]; replacesId?: number | null; templateId?: number },
      ) =>
        db
          .insert(P)
          .values({
            orgId: orgOf(call),
            userId: call.userId,
            status: values.status ?? "generating",
            origin: values.origin,
            tier: values.payload.bundle ? tierOf(values.payload.bundle) : "bundle",
            payload: seal(call, values.payload),
            ideaIds: JSON.stringify(values.ideaIds ?? []),
            replacesId: values.replacesId ?? null,
            templateId: values.templateId ?? null,
            createdAt: now(),
          })
          .returning()
          .get();

      // --- installing and removing as one unit ---------------------------------------------

      const placeOf = (id: number) => ({ href: `/prototypes/${id}`, contractId: "prototypes", page: "detail" });
      const dataKey = (call: Caller, prototypeId: number, key: string) =>
        db
          .select()
          .from(prototypesData)
          .where(and(eq(prototypesData.prototypeId, prototypeId), eq(prototypesData.userId, call.userId), eq(prototypesData.key, key)))
          .get();
      const putData = (call: CallContext, prototypeId: number, key: string, value: string) => {
        const sealed = v(call).encryptString("prototypes.data", value);
        const existing = dataKey(call, prototypeId, key);
        if (existing) db.update(prototypesData).set({ value: sealed, updatedAt: now() }).where(eq(prototypesData.id, existing.id)).run();
        else
          db.insert(prototypesData)
            .values({ orgId: orgOf(call), userId: call.userId, prototypeId, key, value: sealed, updatedAt: now() })
            .run();
      };
      const getData = (call: CallContext, prototypeId: number, key: string) => {
        const row = dataKey(call, prototypeId, key);
        return row ? v(call).decryptString("prototypes.data", row.value) : null;
      };
      const pieces = <K extends Piece["kind"]>(b: Bundle, kind: K) => b.pieces.filter((p): p is Extract<Piece, { kind: K }> => p.kind === kind);

      /**
       * Makes what a bundle describes, as the person: its lists (reusing `reuse`'s where they still exist), notes,
       * reminders and pin. On failure, what it made so far is taken back.
       */
      const place = async (call: CallContext, row: Row, bundle: Bundle, timeZone: string, reuse: Installed) => {
        const who = plain(call);
        const made: { lists: number[]; reminders: number[]; pin?: number } = { lists: [], reminders: [] };
        const lists: Record<string, number> = {};
        const created: string[] = [];
        try {
          const wanted = pieces(bundle, "collection");
          if (wanted.length || existingLists(bundle).length) collections();
          for (const id of existingLists(bundle)) await collections().queries.get(who, { id });
          for (const c of wanted) {
            const old = reuse.lists?.[c.key];
            const kept =
              old === undefined
                ? undefined
                : await collections()
                    .queries.get(who, { id: old })
                    .catch(() => undefined);
            if (kept) {
              if (JSON.stringify(kept.fields) !== JSON.stringify(c.fields)) await collections().commands.update(who, { id: kept.id, fields: c.fields });
              lists[c.key] = kept.id;
              if (reuse.created?.includes(c.key)) created.push(c.key);
            } else {
              const list = await collections().commands.create(who, { name: c.name, fields: c.fields });
              made.lists.push(list.id);
              lists[c.key] = list.id;
              created.push(c.key);
            }
          }
          for (const n of pieces(bundle, "note")) if (getData(call, row.id, `note:${n.key}`) === null) putData(call, row.id, `note:${n.key}`, n.text);
          for (const r of pieces(bundle, "reminder")) {
            const rem = db
              .insert(prototypesReminder)
              .values({
                orgId: orgOf(call),
                userId: call.userId,
                prototypeId: row.id,
                text: v(call).encryptString("prototypes.reminder", r.text),
                weekdays: [...new Set(r.weekdays)].sort().join(","),
                time: r.time,
                timeZone,
                createdAt: now(),
              })
              .returning()
              .get();
            made.reminders.push(rem.id);
          }
          const pin = pieces(bundle, "pin")[0];
          const a = attune();
          if (pin && a) made.pin = (await a.commands.pin(who, { place: placeOf(row.id), when: pin.when })).id;
          return { lists, created, ...(made.pin ? { pinItemId: made.pin } : {}) } satisfies Installed;
        } catch (error) {
          for (const id of made.lists)
            await collections()
              .commands.remove(who, { id })
              .catch(() => undefined);
          if (made.reminders.length) db.delete(prototypesReminder).where(inArray(prototypesReminder.id, made.reminders)).run();
          if (made.pin)
            await attune()
              ?.commands.undo(who, { id: made.pin })
              .catch(() => undefined);
          throw error;
        }
      };

      /** Takes back what installing made. Lists with entries stay unless `keepData` is false; lists it didn't make always stay. */
      const unplace = async (call: CallContext, row: Row, keepData: boolean) => {
        const who = plain(call);
        const done = installedOf(row);
        for (const key of done.created ?? []) {
          const id = done.lists?.[key];
          if (id === undefined) continue;
          const list = await collections()
            .queries.get(who, { id })
            .catch(() => undefined);
          if (list && (!keepData || list.entries === 0))
            await collections()
              .commands.remove(who, { id })
              .catch(() => undefined);
        }
        if (done.pinItemId !== undefined)
          await attune()
            ?.commands.undo(who, { id: done.pinItemId })
            .catch(() => undefined);
        db.delete(prototypesReminder).where(eq(prototypesReminder.prototypeId, row.id)).run();
        if (!keepData) db.delete(prototypesData).where(eq(prototypesData.prototypeId, row.id)).run();
      };

      const noteInAttune = async (call: CallContext, row: Row, bundle: Bundle) => {
        const a = attune();
        if (!a) return;
        const p = payloadOf(call, row);
        await a.commands
          .note(plain(call), {
            contractId: "prototypes",
            key: `prototype:${row.id}`,
            title: bundle.title,
            why: (p.ideas[0] ?? bundle.description).slice(0, 300),
            href: `/prototypes/${row.id}`,
          })
          .catch((error: unknown) => logError(error, "prototypes: attune note failed"));
      };
      const dropInAttune = async (call: Caller, key: string) => {
        await attune()
          ?.commands.drop(plain(call), { contractId: "prototypes", key })
          .catch(() => undefined);
      };

      const install = async (call: CallContext, id: number, timeZone: string) => {
        const row = rowFor(call, id);
        if (row.status !== "draft") throw new OperationError(409, "only a sketch can be installed");
        if (!validTimeZone(timeZone)) throw new OperationError(400, "an unknown time zone");
        const bundle = payloadOf(call, row).bundle;
        if (!bundle) throw new OperationError(409, "the sketch is empty");
        // A new version takes over the lists (and their entries) of the one it replaces.
        const old =
          row.replacesId !== null
            ? db
                .select()
                .from(P)
                .where(and(mine(call), eq(P.id, row.replacesId)))
                .get()
            : undefined;
        const reuse = old?.status === "installed" ? installedOf(old) : {};
        if (old?.status === "installed") {
          await unplace(call, { ...old, installed: JSON.stringify({ ...reuse, created: [] }) }, true);
        }
        const installed = await place(call, row, bundle, timeZone, reuse);
        const app = appOf(bundle);
        db.update(P)
          .set({
            status: "installed",
            installedAt: now(),
            removedAt: null,
            installed: JSON.stringify(installed),
            grants: JSON.stringify(grantsFor(bundle, installed.lists)),
            codeHash: app ? sha256(app.html) : null,
            lastUsedAt: now(),
          })
          .where(eq(P.id, row.id))
          .run();
        if (old?.status === "installed") {
          db.update(P).set({ status: "removed", removedAt: now(), installed: "{}" }).where(eq(P.id, old.id)).run();
          await dropInAttune(call, `prototype:${old.id}`);
        }
        const fresh = rowFor(call, id);
        await noteInAttune(call, fresh, bundle);
        await changed(call);
        return summary(fresh, payloadOf(call, fresh));
      };

      const uninstall = async (call: CallContext, id: number, keepData: boolean, fromAttune = false) => {
        const row = rowFor(call, id);
        if (row.status !== "installed") throw new OperationError(409, "it isn't installed");
        await unplace(call, row, keepData);
        // Lists that stay are remembered, so putting it back (undoing a removal) finds them.
        const kept = keepData ? installedOf(row) : {};
        db.update(P)
          .set({ status: "removed", removedAt: now(), installed: JSON.stringify({ lists: kept.lists ?? {}, created: kept.created ?? [] }) })
          .where(eq(P.id, id))
          .run();
        if (!fromAttune) await dropInAttune(call, `prototype:${id}`);
        await changed(call);
        return summary(rowFor(call, id), payloadOf(call, row));
      };

      /** Puts a removed prototype back, with the lists it kept. */
      const restore = async (call: CallContext, id: number) => {
        const row = rowFor(call, id);
        if (row.status !== "removed") return false;
        const bundle = payloadOf(call, row).bundle;
        if (!bundle) return false;
        const zone = db.select().from(prototypesReminder).where(eq(prototypesReminder.userId, call.userId)).get()?.timeZone ?? "UTC";
        const installed = await place(call, row, bundle, zone, installedOf(row));
        db.update(P)
          .set({ status: "installed", removedAt: null, installed: JSON.stringify(installed), grants: JSON.stringify(grantsFor(bundle, installed.lists)) })
          .where(eq(P.id, id))
          .run();
        await changed(call);
        return true;
      };

      const discard = async (call: CallContext, id: number) => {
        const row = rowFor(call, id);
        if (row.status === "installed") throw new OperationError(409, "remove it first");
        // Its ideas stay marked as used, so they aren't sketched again; what it was goes.
        db.update(P)
          .set({ status: "discarded", payload: seal(call, { bundle: null, ideas: [] }) })
          .where(eq(P.id, id))
          .run();
        await dropInAttune(call, `prototype:${id}`);
        await changed(call);
        return { ...summary(row, payloadOf(call, row)), status: "discarded" as const };
      };

      // --- the bridge: a prototype's code acting for the person ------------------------------

      const logActivity = (call: Caller, prototypeId: number, op: string, outcome: "ok" | "denied" | "error") => {
        db.insert(prototypesActivity)
          .values({ orgId: orgOf(call), userId: call.userId, prototypeId, op, outcome, at: now() })
          .run();
        const old = db
          .select({ id: prototypesActivity.id })
          .from(prototypesActivity)
          .where(eq(prototypesActivity.prototypeId, prototypeId))
          .orderBy(desc(prototypesActivity.at), desc(prototypesActivity.id))
          .limit(10_000)
          .offset(200)
          .all();
        if (old.length)
          db.delete(prototypesActivity)
            .where(
              inArray(
                prototypesActivity.id,
                old.map((o) => o.id),
              ),
            )
            .run();
      };
      const listArg = (installed: Installed, raw: unknown): number => {
        if (typeof raw === "number" && Number.isInteger(raw)) return raw;
        if (typeof raw === "string") {
          const id = installed.lists?.[raw.replace(/^\$/, "")];
          if (id !== undefined) return id;
        }
        throw new OperationError(400, "which list?");
      };
      const bridge = async (call: CallContext, id: number, op: keyof typeof BRIDGE_OPS, input: Record<string, unknown>, language: string) => {
        const row = rowFor(call, id);
        if (row.status !== "installed" || !row.codeHash) throw new OperationError(409, "it isn't installed");
        const installed = installedOf(row);
        const grants = grantsOf(row);
        const bundle = payloadOf(call, row).bundle!;
        const need = BRIDGE_OPS[op];
        const listId = need === "read" || need === "add" ? listArg(installed, input.collection) : undefined;
        const granted = grants.some((g) => g.kind === need && (listId === undefined || ("collectionId" in g && g.collectionId === listId)));
        if (!granted) throw new OperationError(403, `it wasn't granted ${need}`);
        // As the person, with no more than it was granted: the host checks this session at every call it makes.
        const as: Caller = { ...plain(call), session: { id: `prototype:${id}`, label: bundle.title, statements: statementsFor(grants) } };
        const str = (x: unknown, max: number) => {
          if (typeof x !== "string" || !x.trim()) throw new OperationError(400, "text needed");
          return x.slice(0, max);
        };
        const entryId = () => {
          if (typeof input.id !== "number") throw new OperationError(400, "which entry?");
          return input.id;
        };
        const values = () => {
          if (typeof input.values !== "object" || input.values === null || Array.isArray(input.values)) throw new OperationError(400, "values needed");
          return input.values as Record<string, unknown>;
        };
        switch (op) {
          case "collection": {
            const c = await collections().queries.get(as, { id: listId! });
            return { id: c.id, name: c.name, fields: c.fields };
          }
          case "entries": {
            const limit = typeof input.limit === "number" ? Math.max(1, Math.min(200, Math.floor(input.limit))) : 100;
            return (await collections().queries.entries(as, { collectionId: listId!, limit })).map((e) => ({
              id: e.id,
              values: e.values,
              createdAt: e.createdAt,
            }));
          }
          case "add": {
            const e = await collections().commands.add(as, { collectionId: listId!, values: values() });
            return { id: e.id, values: e.values, createdAt: e.createdAt };
          }
          case "edit": {
            const e = await collections().commands.edit(as, { id: entryId(), values: values() });
            return { id: e.id, values: e.values, createdAt: e.createdAt };
          }
          case "remove":
            return collections().commands.removeEntry(as, { id: entryId() });
          case "ask": {
            const prompt = askPrompt({ language, text: str(input.prompt, 4000) });
            const { value } = await withModel(
              call,
              "ask",
              async (m) => {
                // The model is the app's (its own module calls), not the prototype's data access: asked as the person, once `ask` was granted.
                const r = await m.generate(plain(call), { ...prompt }, use);
                return { value: r.text, tokens: r.tokens ?? estimateTokens(prompt.system, prompt.prompt, r.text) };
              },
              { prototypeId: id },
            );
            return { text: value };
          }
          case "load": {
            const raw = getData(call, id, `app:${str(input.key, 60)}`);
            return raw === null ? null : (JSON.parse(raw) as unknown);
          }
          case "save": {
            const text = JSON.stringify(input.value ?? null);
            if (text.length > 20_000) throw new OperationError(400, "too much to keep");
            putData(call, id, `app:${str(input.key, 60)}`, text);
            return { ok: true };
          }
        }
      };

      // --- reminders ---------------------------------------------------------------------

      const reminderDto = (call: CallContext, r: typeof prototypesReminder.$inferSelect, title: string): Reminder => {
        const weekdays = r.weekdays.split(",").map(Number);
        const due = lastDue(weekdays, r.time, r.timeZone, now());
        return {
          id: r.id,
          prototypeId: r.prototypeId,
          title,
          text: v(call).decryptString("prototypes.reminder", r.text),
          weekdays,
          time: r.time,
          timeZone: r.timeZone,
          due: due !== null && due > Math.max(r.doneAt ?? 0, r.createdAt),
          dueAt: due === null ? null : iso(due),
        };
      };
      const remindersOf = (call: CallContext) => {
        const rows = db
          .select()
          .from(prototypesReminder)
          .where(and(eq(prototypesReminder.orgId, orgOf(call)), eq(prototypesReminder.userId, call.userId)))
          .all();
        const titles = new Map<number, string>();
        const titleOf = (id: number) => {
          if (!titles.has(id)) {
            const row = db.select().from(P).where(eq(P.id, id)).get();
            titles.set(id, row ? (payloadOf(call, row).bundle?.title ?? "") : "");
          }
          return titles.get(id)!;
        };
        return rows.map((r) => ({ row: r, dto: reminderDto(call, r, titleOf(r.prototypeId)) }));
      };

      // --- usage, proving, suggestions ---------------------------------------------------------

      const lastActive = async (call: Caller, r: Row) => {
        let last = Math.max(r.lastUsedAt ?? 0, r.installedAt ?? 0);
        const lists = Object.values(installedOf(r).lists ?? {});
        if (lists.length && options.collections)
          for (const id of lists) {
            const c = await collections()
              .queries.get(plain(call), { id })
              .catch(() => undefined);
            if (c?.lastAddedAt) last = Math.max(last, Date.parse(c.lastAddedAt));
          }
        return last;
      };
      const SAY = {
        draft: L("Try a sketch: {title}?", "Vyzkoušet náčrt: {title}?"),
        draftWhy: L("Made from {count} of your ideas: {ideas}", "Vzniklo z {count} vašich nápadů: {ideas}"),
        look: L("Have a look", "Podívat se"),
        share: L("Share {title} with others?", "Nabídnout {title} ostatním?"),
        shareApp: L("Make {title} a lasting part of the app?", "Udělat z {title} trvalou součást aplikace?"),
        shareWhy: L("You've used it on {days} days since you added it {weeks} weeks ago.", "Používali jste ho {days} dní od přidání před {weeks} týdny."),
        shareYes: L("Show me what's shared", "Ukázat, co se sdílí"),
        remove: L("Remove {title}?", "Odebrat {title}?"),
        removeWhy: L(
          "You haven't used it in {days} days. Its lists and what's in them stay.",
          "Nepoužili jste ho {days} dní. Jeho seznamy i jejich obsah zůstanou.",
        ),
        removeYes: L("Remove it", "Odebrat"),
      };
      const suggestions = async (call: CallContext, language: string): Promise<SuggestionInfo[]> => {
        const rows = db
          .select()
          .from(P)
          .where(and(mine(call), inArray(P.status, ["draft", "installed"])))
          .orderBy(desc(P.createdAt))
          .all();
        const out: SuggestionInfo[] = [];
        const t = now();
        for (const r of rows) {
          const p = payloadOf(call, r);
          const title = p.bundle?.title ?? "";
          if (r.status === "draft" && r.origin === "suggested" && p.bundle) {
            out.push({
              key: `prototype:${r.id}`,
              title: say(SAY.draft, language, { title }),
              why: say(SAY.draftWhy, language, { count: p.ideas.length, ideas: p.ideas.map((i) => `“${i.slice(0, 60)}”`).join(", ") }).slice(0, 400),
              action: say(SAY.look, language),
              href: `/prototypes/${r.id}`,
            });
            continue;
          }
          if (r.status !== "installed") continue;
          const last = await lastActive(call, r);
          if (last <= t - limits.idleDays * DAY) {
            out.push({
              key: `remove:${r.id}`,
              title: say(SAY.remove, language, { title }),
              why: say(SAY.removeWhy, language, { days: Math.floor((t - last) / DAY) }),
              action: say(SAY.removeYes, language),
            });
          } else if (sharing && (r.installedAt ?? t) <= t - limits.provenDays * DAY && last >= t - 7 * DAY && !shareOf(r)) {
            out.push({
              key: `share:${r.id}`,
              title: say(sharing === "app" ? SAY.shareApp : SAY.share, language, { title }),
              why: say(SAY.shareWhy, language, { days: r.usedDays, weeks: Math.floor((t - r.installedAt!) / (7 * DAY)) }),
              action: say(SAY.shareYes, language),
              href: `/prototypes/${r.id}/share`,
            });
          }
        }
        return out;
      };
      const keyOf = (key: string) => {
        const m = /^(prototype|share|remove):(\d+)$/.exec(key);
        if (!m) throw new OperationError(400, "not a prototypes suggestion");
        return { kind: m[1] as "prototype" | "share" | "remove", id: Number(m[2]) };
      };

      // --- sharing -----------------------------------------------------------------------

      const shareDto = (r: typeof prototypesShare.$inferSelect): Share => {
        const bundle = bundleDto.parse(JSON.parse(r.spec));
        return {
          id: r.id,
          prototypeId: r.prototypeId,
          title: r.title,
          description: r.description,
          status: r.status,
          tier: tierOf(bundle),
          bundle,
          idea: r.idea,
          creditUserId: r.creditUserId,
          codeHash: r.codeHash,
          note: r.note,
          createdAt: iso(r.createdAt),
          decidedAt: isoOrNull(r.decidedAt),
        };
      };
      const templateDto = (r: typeof prototypesTemplate.$inferSelect): Template => {
        const bundle = bundleDto.parse(JSON.parse(r.spec));
        return {
          id: r.id,
          title: r.title,
          description: r.description,
          tier: tierOf(bundle),
          bundle,
          codeHash: r.codeHash,
          creditUserId: r.creditUserId,
          createdAt: iso(r.createdAt),
        };
      };
      /** A bundle others can install: the person's existing lists become list pieces of the same shape (never their entries). */
      const portable = async (call: Caller, bundle: Bundle): Promise<Bundle> => {
        const ids = existingLists(bundle);
        if (!ids.length) return bundle;
        const keys = new Map<number, string>();
        const extra: Piece[] = [];
        for (const id of ids) {
          const c = await collections().queries.get(plain(call), { id });
          const key = `list_${keys.size + 1}`;
          keys.set(id, `$${key}`);
          extra.push({ kind: "collection", key, name: c.name, fields: c.fields });
        }
        const swap = (ref: string | number) => (typeof ref === "number" ? (keys.get(ref) ?? ref) : ref);
        const rewritten = bundle.pieces.map((p): Piece => {
          if (p.kind === "app") return { ...p, capabilities: p.capabilities.map((c) => ("collection" in c ? { ...c, collection: swap(c.collection) } : c)) };
          if ("collection" in p && p.collection !== undefined) return { ...p, collection: swap(p.collection) } as Piece;
          return p;
        });
        return bundleDto.parse({ ...bundle, pieces: [...extra, ...rewritten] });
      };
      const orgShare = (call: Caller, id: number) => {
        const r = db
          .select()
          .from(prototypesShare)
          .where(and(eq(prototypesShare.id, id), eq(prototypesShare.orgId, orgOf(call))))
          .get();
        if (!r) throw new OperationError(404, "no such share");
        return r;
      };
      const briefOf = (s: Share) => {
        const name =
          s.title
            .toLowerCase()
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
            .slice(0, 40) || "prototype";
        const lists = s.bundle.pieces.filter((p): p is Extract<Piece, { kind: "collection" }> => p.kind === "collection");
        const app = s.bundle.pieces.find((p): p is Extract<Piece, { kind: "app" }> => p.kind === "app");
        const md = [
          `# Graduate "${s.title}" to modules/${name}`,
          "",
          `A prototype someone in the app built and kept using, approved by the owner to become a real module. Work from AGENTS.md: a contract, migrations, privacy hooks (\`ctx.privacy.handle\`), declared actions, \`org_id\` on every row, en and cs strings for the web part, tests with \`createTestHost\` and \`mountWeb\`, and a page in apps/demo. A human reviews the PR; nothing from the prototype runs as is.`,
          "",
          "## What it's for",
          "",
          s.description || "(no description)",
          ...(s.idea ? ["", "## The idea it came from", "", s.idea] : []),
          "",
          "## What it does today (as data)",
          "",
          ...s.bundle.pieces.map((p) => {
            switch (p.kind) {
              case "collection":
                return `- A list "${p.name}" (\`${p.key}\`): ${p.fields.map((f) => `${f.label} (${f.kind}${f.required ? ", required" : ""}${f.choices ? `: ${f.choices.join(" / ")}` : ""})`).join("; ")}.`;
              case "quickAdd":
                return `- A quick add to ${p.collection}.`;
              case "list":
                return `- The latest ${p.limit} entries of ${p.collection} ("${p.label}").`;
              case "chart":
                return `- A chart "${p.label}": entries of ${p.collection} per ${p.by}, the last ${p.span}.`;
              case "prompt":
                return `- An AI prompt "${p.label}": ${p.text}${p.collection ? ` (with ${p.collection}'s entries)` : ""}.`;
              case "note":
                return `- A note "${p.label}".`;
              case "reminder":
                return `- A reminder "${p.text}" on weekdays ${p.weekdays.join(", ")} (0 = Sunday) at ${p.time}, in the person's time zone.`;
              case "pin":
                return `- Pinned to the home page${p.when ? ` (first on weekday ${p.when.weekday}, part ${p.when.part})` : ""}.`;
              case "app":
                return `- Generated code (sandboxed) asking for: ${p.capabilities.map((c) => ("collection" in c ? `${c.kind} ${c.collection}` : c.kind)).join(", ") || "nothing"}.`;
            }
          }),
          "",
          "## Suggested shape",
          "",
          `- Tables: ${lists.length ? lists.map((l) => `\`${name.replace(/-/g, "_")}_${l.key}\` (org_id, owner, the fields above as columns; personal data encrypted with the owner's vault like collections)`).join(", ") : "none needed beyond the module's own"}.`,
          "- Queries and commands for each list (list, get, add, edit, remove), checked as the caller; `lookup`, `metrics` and `context` where they help.",
          "- A web part with the pages and components the pieces above describe; strings in en and cs.",
          ...(app
            ? [
                "",
                "## The prototype's code",
                "",
                `SHA-256 \`${s.codeHash ?? ""}\`. A reference for behaviour only: rewrite it as React with @hakeee/ui, calling the module's own operations.`,
                "",
                "```html",
                app.html,
                "```",
              ]
            : []),
        ];
        return { name, markdown: md.join("\n") };
      };

      // --- metrics -----------------------------------------------------------------------

      const pointsOf = (call: Caller, column: typeof P.createdAt | typeof P.installedAt | typeof P.removedAt, from: string, to: string) =>
        db
          .select()
          .from(P)
          .where(
            and(
              mine(call),
              isNotNull(column),
              gte(column, Date.parse(`${from}T00:00:00Z`)),
              lte(column, Date.parse(`${to}T00:00:00Z`) + DAY - 1),
              column === P.createdAt ? ne(P.origin, "template") : undefined,
            ),
          )
          .all()
          .map((r) => ({ date: iso((column === P.createdAt ? r.createdAt : column === P.installedAt ? r.installedAt : r.removedAt)!).slice(0, 10), value: 1 }));
      const metrics = defineMetrics<Caller>(
        {
          sketched: { label: L("Prototypes sketched", "Načrtnuté prototypy"), unit: "count", points: (c, from, to) => pointsOf(c, P.createdAt, from, to) },
          installed: {
            label: L("Prototypes installed", "Nainstalované prototypy"),
            unit: "count",
            points: (c, from, to) => pointsOf(c, P.installedAt, from, to),
          },
          removed: {
            label: L("Prototypes removed", "Odebrané prototypy"),
            unit: "count",
            help: L("Installed, then taken out: a sign one missed.", "Nainstalované a pak odebrané: nesedly."),
            points: (c, from, to) => pointsOf(c, P.removedAt, from, to),
          },
          inUse: {
            label: L("Prototypes in use", "Používané prototypy"),
            unit: "count",
            current: (c) =>
              db
                .select()
                .from(P)
                .where(and(mine(c), eq(P.status, "installed")))
                .all().length,
          },
          withCode: {
            label: L("In use, with code", "Používané, s kódem"),
            unit: "count",
            help: L("How many needed code (tier 2) rather than a bundle of data.", "Kolik potřebovalo kód místo skladby dat."),
            current: (c) =>
              db
                .select()
                .from(P)
                .where(and(mine(c), eq(P.status, "installed"), eq(P.tier, "code")))
                .all().length,
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      // --- privacy -----------------------------------------------------------------------

      ctx.privacy.handle("user", {
        export: (call, userId) => {
          const rows = db.select().from(P).where(eq(P.userId, userId)).all();
          const shares = db.select().from(prototypesShare).where(eq(prototypesShare.userId, userId)).all();
          if (!rows.length && !shares.length) return undefined;
          // Encrypted with the person's vault: readable only when they export their own data, unlocked.
          const own = call.vault && call.userId === userId ? (call as CallContext) : undefined;
          return {
            prototypes: rows.map((r) => ({
              orgId: r.orgId,
              status: r.status,
              tier: r.tier,
              createdAt: iso(r.createdAt),
              ...(own ? { ...payloadOf(own, r), request: undefined } : { content: "encrypted with the person's vault" }),
              grants: grantsOf(r),
            })),
            notes: own
              ? db
                  .select()
                  .from(prototypesData)
                  .where(eq(prototypesData.userId, userId))
                  .all()
                  .map((d) => ({ prototypeId: d.prototypeId, key: d.key, value: v(own).decryptString("prototypes.data", d.value) }))
              : db.select().from(prototypesData).where(eq(prototypesData.userId, userId)).all().length,
            shares: shares.map((s) => ({ title: s.title, status: s.status, idea: s.idea, createdAt: iso(s.createdAt) })),
            usage: db.select().from(prototypesUsage).where(eq(prototypesUsage.userId, userId)).all(),
          };
        },
        erase: (_call, userId) => {
          // Published templates stay (they're descriptions), but no longer name or point to the person.
          db.update(prototypesTemplate).set({ creditUserId: null }).where(eq(prototypesTemplate.creditUserId, userId)).run();
          const removed =
            db.delete(prototypesData).where(eq(prototypesData.userId, userId)).run().changes +
            db.delete(prototypesReminder).where(eq(prototypesReminder.userId, userId)).run().changes +
            db.delete(prototypesActivity).where(eq(prototypesActivity.userId, userId)).run().changes +
            db.delete(prototypesSettings).where(eq(prototypesSettings.userId, userId)).run().changes +
            db.delete(prototypesUsage).where(eq(prototypesUsage.userId, userId)).run().changes +
            db.delete(prototypesShare).where(eq(prototypesShare.userId, userId)).run().changes +
            db.delete(P).where(eq(P.userId, userId)).run().changes;
          return { removed };
        },
      });

      const settingsDto = (call: CallContext): PrototypeSettings => {
        const s = settingsRow(call);
        const u = usageRow(call);
        return {
          appModel: options.model ? { name: options.model.name, kind: options.model.kind } : null,
          own: s?.ownBaseUrl && s.ownModel ? { baseUrl: s.ownBaseUrl, model: s.ownModel, hasKey: !!s.ownKey } : null,
          ownFor: s?.ownFor ?? "code",
          monthlyTokens: s?.monthlyTokens ?? null,
          usage: { month: month(), tokens: u?.tokens ?? 0, ownTokens: u?.ownTokens ?? 0 },
        };
      };
      const usedIdeaIds = (call: Caller) =>
        new Set(
          db
            .select({ ids: P.ideaIds })
            .from(P)
            .where(mine(call))
            .all()
            .flatMap((r) => json<number[]>(r.ids, [])),
        );

      ctx.jobs.handle("sketch", (call, { id }) => runSketch(call, id));

      // Daily: a sketch from ideas on one theme, when there's no suggested one waiting already.
      ctx.jobs.handle("scan", async (call) => {
        const source = ideasSource();
        if (!source || !options.ideas) return;
        const waiting = db
          .select()
          .from(P)
          .where(and(mine(call), eq(P.origin, "suggested"), inArray(P.status, ["generating", "draft"])))
          .get();
        if (waiting) return;
        const used = usedIdeaIds(call);
        const ideas: { id: number; text: string }[] = [];
        for (const kind of options.ideas.kinds)
          for (const e of await source.queries.list(plain(call), { status: "open", kind, limit: 100 }))
            if (!used.has(e.id)) ideas.push({ id: e.id, text: e.text });
        if (ideas.length < minIdeas) return;
        let themes: z.infer<typeof themesDto>["themes"];
        try {
          ({ value: themes } = await withModel(call, "themes", async (m) => {
            const { value, tokens } = await generateChecked(m, call, use, themesDto, themesPrompt(ideas, minIdeas));
            return { value: value.themes, tokens };
          }));
        } catch (error) {
          if (error instanceof ModelDown) throw new JobDeferredError(60 * 60_000, "model unavailable");
          if (error instanceof SketchError) return;
          throw error;
        }
        const known = new Map(ideas.map((i) => [i.id, i.text]));
        const best = themes
          .map((t) => ({ ...t, ideaIds: [...new Set(t.ideaIds)].filter((id) => known.has(id)) }))
          .filter((t) => t.ideaIds.length >= minIdeas)
          .sort((a, b) => b.ideaIds.length - a.ideaIds.length)[0];
        if (!best) return;
        const row = newRow(call, {
          origin: "suggested",
          ideaIds: best.ideaIds,
          payload: { bundle: null, ideas: best.ideaIds.map((id) => known.get(id)!), request: { language: "en", purpose: "bundle" } },
        });
        await runSketch(call, row.id);
      });

      // Every 15 minutes while the person is around: due reminders go out through the app's `notify`, once each.
      ctx.jobs.handle("remind", async (call) => {
        if (!options.notify) return;
        for (const { row, dto } of remindersOf(call)) {
          if (!dto.due || (row.sentAt ?? 0) >= Date.parse(dto.dueAt!)) continue;
          await options.notify(plain(call), { title: dto.title, body: dto.text, href: `/prototypes/${row.prototypeId}` });
          db.update(prototypesReminder).set({ sentAt: now() }).where(eq(prototypesReminder.id, row.id)).run();
        }
      });

      return {
        queries: {
          list: (call) =>
            db
              .select()
              .from(P)
              .where(and(mine(call), ne(P.status, "discarded")))
              .orderBy(desc(P.createdAt), desc(P.id))
              .all()
              .map((r) => summary(r, payloadOf(call, r))),
          get: (call, { id }) => full(call, rowFor(call, id)),
          code: (call, { id }) => {
            const row = rowFor(call, id);
            const app = appOf(payloadOf(call, row).bundle ?? ({ title: "", description: "", pieces: [] } as unknown as Bundle));
            if (!app) throw new OperationError(404, "it has no code");
            const hash = sha256(app.html);
            if (row.status === "installed" && hash !== row.codeHash) throw new OperationError(409, "its code isn't the version installed: it won't run");
            if (row.status !== "installed" && row.status !== "draft") throw new OperationError(409, "it isn't installed");
            return { html: app.html, hash };
          },
          data: (call, { id }) => {
            rowFor(call, id);
            return Object.fromEntries(
              db
                .select()
                .from(prototypesData)
                .where(and(eq(prototypesData.prototypeId, id), eq(prototypesData.userId, call.userId)))
                .all()
                .filter((d) => d.key.startsWith("note:") || d.key.startsWith("answer:"))
                .map((d) => [d.key, v(call).decryptString("prototypes.data", d.value)]),
            );
          },
          reminders: (call) => remindersOf(call).map((r) => r.dto),
          activity: (call, { id }) => {
            rowFor(call, id);
            return db
              .select()
              .from(prototypesActivity)
              .where(and(eq(prototypesActivity.prototypeId, id), eq(prototypesActivity.userId, call.userId)))
              .orderBy(desc(prototypesActivity.at), desc(prototypesActivity.id))
              .limit(50)
              .all()
              .map((a) => ({ op: a.op, outcome: a.outcome, at: iso(a.at) }));
          },
          settings: (call) => settingsDto(call),
          shares: (call) =>
            db
              .select()
              .from(prototypesShare)
              .where(and(eq(prototypesShare.orgId, orgOf(call)), eq(prototypesShare.userId, call.userId)))
              .orderBy(desc(prototypesShare.id))
              .all()
              .map(shareDto),
          templates: (call) =>
            db
              .select()
              .from(prototypesTemplate)
              .where(eq(prototypesTemplate.orgId, orgOf(call)))
              .orderBy(desc(prototypesTemplate.id))
              .all()
              .map(templateDto),
          reviews: (call) =>
            db
              .select()
              .from(prototypesShare)
              .where(and(eq(prototypesShare.orgId, orgOf(call)), eq(prototypesShare.status, "pending")))
              .orderBy(prototypesShare.id)
              .all()
              .map(shareDto),
          brief: (call, { shareId }) => {
            const s = orgShare(call, shareId);
            if (s.status === "withdrawn" || s.status === "declined") throw new OperationError(409, "that share isn't open");
            return briefOf(shareDto(s));
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          suggestions: (call, { language = "en" }) => suggestions(call, language),
          modelOf: (call, { purpose, prototypeId }) => {
            try {
              const { model, own } = modelFor(call, purpose, prototypeId === undefined ? {} : { prototypeId });
              return { name: model.name, kind: model.kind, own };
            } catch {
              return null;
            }
          },
        },
        commands: {
          sketch: async (call, { text, ideaIds = [], language = "en", lists, cloud }) => {
            if (!text && !ideaIds.length) throw new OperationError(400, "say what to sketch");
            const ideas = ideaIds.length ? await ideaTexts(call, ideaIds) : [];
            const row = newRow(call, {
              origin: "asked",
              ideaIds,
              payload: {
                bundle: null,
                ideas: ideas.length ? ideas : text ? [text] : [],
                request: { ...(text ? { text } : {}), ideaIds, language, purpose: "bundle", ...(lists ? { lists } : {}), ...(cloud ? { cloud } : {}) },
              },
            });
            await ctx.jobs.enqueue(call, "sketch", { id: row.id });
            await changed(call);
            return summary(row, payloadOf(call, row));
          },
          buildCode: async (call, { id, language = "en", lists, ideas, cloud }) => {
            const row = rowFor(call, id);
            const p = payloadOf(call, row);
            const request = {
              language,
              purpose: "code" as const,
              ...(lists ? { lists } : {}),
              ...(ideas === false ? { ideas: false } : {}),
              ...(cloud ? { cloud } : {}),
            };
            if (row.status === "draft" || row.status === "failed") {
              db.update(P)
                .set({ status: "generating", payload: seal(call, { ...p, error: undefined, request } as Payload) })
                .where(eq(P.id, id))
                .run();
              await ctx.jobs.enqueue(call, "sketch", { id });
              await changed(call);
              return summary(rowFor(call, id), payloadOf(call, rowFor(call, id)));
            }
            if (row.status !== "installed") throw new OperationError(409, "it isn't a sketch or installed");
            // A new version is a new sketch: the installed code keeps running until the person installs this one.
            const next = newRow(call, {
              origin: "revision",
              replacesId: id,
              ideaIds: json<number[]>(row.ideaIds, []),
              payload: { bundle: p.bundle, ideas: p.ideas, request },
            });
            await ctx.jobs.enqueue(call, "sketch", { id: next.id });
            await changed(call);
            return summary(next, payloadOf(call, next));
          },
          install: (call, { id, timeZone }) => install(call, id, timeZone),
          uninstall: (call, { id, keepData = true }) => uninstall(call, id, keepData),
          discard: (call, { id }) => discard(call, id),
          revoke: async (call, { id, grant }) => {
            const row = rowFor(call, id);
            const left = grantsOf(row).filter((g) => JSON.stringify(g) !== JSON.stringify(grant));
            db.update(P)
              .set({ grants: JSON.stringify(left) })
              .where(eq(P.id, id))
              .run();
            await changed(call);
            return full(call, rowFor(call, id));
          },
          touch: (call, { id }) => {
            const row = rowFor(call, id);
            if (row.status === "installed") {
              const day = new Date(now()).toISOString().slice(0, 10);
              db.update(P)
                .set({ lastUsedAt: now(), lastUsedDay: day, usedDays: row.lastUsedDay === day ? row.usedDays : row.usedDays + 1 })
                .where(eq(P.id, id))
                .run();
            }
            return { ok: true as const };
          },
          saveNote: async (call, { id, key, text }) => {
            const row = rowFor(call, id);
            if (!pieces(payloadOf(call, row).bundle ?? ({ pieces: [] } as unknown as Bundle), "note").some((n) => n.key === key))
              throw new OperationError(404, "no such note");
            putData(call, id, `note:${key}`, text);
            await changed(call);
            return { ok: true as const };
          },
          ask: async (call, { id, key, language = "en" }) => {
            const row = rowFor(call, id);
            if (row.status !== "installed") throw new OperationError(409, "install it first");
            const p = payloadOf(call, row).bundle!;
            const piece = pieces(p, "prompt").find((x) => x.key === key);
            if (!piece) throw new OperationError(404, "no such prompt");
            let list: Parameters<typeof askPrompt>[0]["list"];
            if (piece.collection !== undefined) {
              const listId = listArg(installedOf(row), piece.collection);
              const c = await collections().queries.get(plain(call), { id: listId });
              const entries = await collections().queries.entries(plain(call), { collectionId: listId, limit: limits.askEntries });
              list = { name: c.name, fields: c.fields, entries: entries.map((e) => ({ ...e.values, added: e.createdAt.slice(0, 10) })) };
            }
            const prompt = askPrompt({ language, text: piece.text, ...(list ? { list } : {}) });
            let result: { value: string; model: PrototypeModel };
            try {
              result = await withModel(
                call,
                "ask",
                async (m) => {
                  const r = await m.generate(plain(call), prompt, use);
                  return { value: r.text, tokens: r.tokens ?? estimateTokens(prompt.system, prompt.prompt, r.text) };
                },
                { prototypeId: id },
              );
            } catch (error) {
              if (error instanceof SketchError) throw new OperationError(409, error.message);
              if (error instanceof ModelDown) throw new OperationError(503, "the model isn't reachable right now");
              throw error;
            }
            putData(call, id, `answer:${key}`, result.value);
            await changed(call);
            return { text: result.value, model: result.model.name };
          },
          bridge: async (call, { id, op, input, language = "en" }) => {
            try {
              const value = await bridge(call, id, op, input, language);
              logActivity(call, id, op, "ok");
              return { value };
            } catch (error) {
              const denied = error instanceof OperationError && error.status === 403;
              if (!(error instanceof OperationError && error.status === 404 && op === "load")) logActivity(call, id, op, denied ? "denied" : "error");
              if (error instanceof SketchError) throw new OperationError(409, error.message);
              if (error instanceof ModelDown) throw new OperationError(503, "the model isn't reachable right now");
              throw error;
            }
          },
          doneReminder: async (call, { id }) => {
            const r = db
              .select()
              .from(prototypesReminder)
              .where(and(eq(prototypesReminder.id, id), eq(prototypesReminder.userId, call.userId), eq(prototypesReminder.orgId, orgOf(call))))
              .get();
            if (!r) throw new OperationError(404, "no such reminder");
            db.update(prototypesReminder).set({ doneAt: now() }).where(eq(prototypesReminder.id, id)).run();
            await changed(call);
            return remindersOf(call).find((x) => x.row.id === id)!.dto;
          },
          saveSettings: async (call, input) => {
            const existing = settingsRow(call);
            const values: Partial<typeof prototypesSettings.$inferInsert> = { updatedAt: now() };
            if (input.own === null) Object.assign(values, { ownBaseUrl: null, ownModel: null, ownKey: null });
            else if (input.own) {
              const problem = checkOwnUrl(input.own.baseUrl, options.ownHosts);
              if (problem) throw new OperationError(400, `that address won't do: ${problem}`);
              Object.assign(values, {
                ownBaseUrl: input.own.baseUrl.replace(/\/+$/, ""),
                ownModel: input.own.model,
                ...(input.own.apiKey !== undefined ? { ownKey: input.own.apiKey ? v(call).encryptString("prototypes.key", input.own.apiKey) : null } : {}),
              });
            }
            if (input.ownFor) values.ownFor = input.ownFor;
            if (input.monthlyTokens !== undefined) values.monthlyTokens = input.monthlyTokens;
            if (existing) db.update(prototypesSettings).set(values).where(eq(prototypesSettings.id, existing.id)).run();
            else
              db.insert(prototypesSettings)
                .values({ orgId: orgOf(call), userId: call.userId, ...values, updatedAt: now() })
                .run();
            await changed(call);
            return settingsDto(call);
          },
          share: async (call, { id, includeIdea, credit }) => {
            const row = rowFor(call, id);
            if (row.status !== "installed") throw new OperationError(409, "only one in use can be shared");
            const open = shareOf(row);
            if (open && open.status !== "withdrawn" && open.status !== "declined") throw new OperationError(409, "it's shared already");
            const p = payloadOf(call, row);
            const bundle = await portable(call, p.bundle!);
            const app = appOf(bundle);
            const created = db
              .insert(prototypesShare)
              .values({
                orgId: orgOf(call),
                userId: call.userId,
                prototypeId: id,
                status: "pending",
                title: bundle.title,
                description: bundle.description,
                spec: JSON.stringify(bundle),
                idea: includeIdea && p.ideas.length ? p.ideas.join("\n\n").slice(0, 4000) : null,
                creditUserId: credit ? call.userId : null,
                codeHash: app ? sha256(app.html) : null,
                createdAt: now(),
              })
              .returning()
              .get();
            await dropInAttune(call, `share:${id}`);
            await ctx.emit(call, "library", {});
            await changed(call);
            return shareDto(created);
          },
          withdrawShare: async (call, { id }) => {
            const s = orgShare(call, id);
            if (s.userId !== call.userId) throw new OperationError(404, "no such share");
            if (s.status !== "pending") throw new OperationError(409, "it's been decided already");
            db.update(prototypesShare).set({ status: "withdrawn", decidedAt: now() }).where(eq(prototypesShare.id, id)).run();
            await ctx.emit(call, "library", {});
            return shareDto(orgShare(call, id));
          },
          decideShare: async (call, { id, decision, note }) => {
            const s = orgShare(call, id);
            if (s.status !== "pending") throw new OperationError(409, "it's been decided already");
            const status = decision === "publish" ? "published" : decision === "graduate" ? "graduated" : "declined";
            db.update(prototypesShare)
              .set({ status, decidedAt: now(), decidedBy: call.userId, note: note ?? null })
              .where(eq(prototypesShare.id, id))
              .run();
            if (decision === "publish")
              db.insert(prototypesTemplate)
                .values({
                  orgId: s.orgId,
                  shareId: s.id,
                  title: s.title,
                  description: s.description,
                  spec: s.spec,
                  codeHash: s.codeHash,
                  creditUserId: s.creditUserId,
                  createdAt: now(),
                })
                .run();
            await ctx.emit(call, "library", {});
            await changed(call);
            return shareDto(orgShare(call, id));
          },
          installTemplate: async (call, { id }) => {
            const t = db
              .select()
              .from(prototypesTemplate)
              .where(and(eq(prototypesTemplate.id, id), eq(prototypesTemplate.orgId, orgOf(call))))
              .get();
            if (!t) throw new OperationError(404, "no such template");
            const bundle = bundleDto.parse(JSON.parse(t.spec));
            const app = appOf(bundle);
            // Pinned by hash: a template's code is exactly what the owner approved.
            if ((app ? sha256(app.html) : null) !== t.codeHash) throw new OperationError(409, "the template's code isn't what was approved");
            const row = newRow(call, { origin: "template", status: "draft", templateId: t.id, payload: { bundle, ideas: [] } });
            await changed(call);
            return summary(row, payloadOf(call, row));
          },
          removeTemplate: async (call, { id }) => {
            const removed = db
              .delete(prototypesTemplate)
              .where(and(eq(prototypesTemplate.id, id), eq(prototypesTemplate.orgId, orgOf(call))))
              .run().changes;
            if (removed) await ctx.emit(call, "library", {});
            return { removed: removed > 0 };
          },
          applySuggestion: async (call, { key }) => {
            const { kind, id } = keyOf(key);
            const row = rowFor(call, id);
            if (kind === "prototype") {
              if (row.status !== "draft") throw new OperationError(409, "that sketch is gone");
              return { href: `/prototypes/${id}` };
            }
            if (kind === "share") return { href: `/prototypes/${id}/share` };
            await uninstall(call, id, true, true);
            return {};
          },
          revertSuggestion: async (call, { key }) => {
            const { kind, id } = keyOf(key);
            const row = db
              .select()
              .from(P)
              .where(and(mine(call), eq(P.id, id)))
              .get();
            if (!row) return { reverted: false };
            if (kind === "prototype") {
              if (row.status === "installed") return (await uninstall(call, id, true, true), { reverted: true });
              if (row.status === "draft" || row.status === "failed") return (await discard(call, id), { reverted: true });
              return { reverted: false };
            }
            if (kind === "share") {
              const s = shareOf(row);
              if (s?.status !== "pending") return { reverted: false };
              db.update(prototypesShare).set({ status: "withdrawn", decidedAt: now() }).where(eq(prototypesShare.id, s.id)).run();
              await ctx.emit(call, "library", {});
              return { reverted: true };
            }
            return { reverted: await restore(call, id) };
          },
        },
      };
    },
  });
}
