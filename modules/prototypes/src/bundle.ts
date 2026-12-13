/**
 * The prototype format: a **bundle** of pieces the platform already stores as data (a list with fields, a quick
 * add, a chart, a prompt, a note, a reminder, a pin), and at most one **app** piece: generated code that runs in a
 * sandboxed frame and reaches the person's data only through the capabilities they granted. Pure: no database,
 * shared by the server (checking what a model wrote), the web part (previews) and other languages
 * (`schemas/prototypes.json`).
 */
import type { PolicyStatement } from "@hakeee/module-host";
import { formFields, type FormField } from "@hakeee/module-kit/forms";
import { z } from "zod";

const key = z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, "lowercase letters, digits and _");
/** A list in the bundle (`$log`, a `collection` piece's key) or one of the person's existing ones, by id. */
export const collectionRef = z.union([z.string().regex(/^\$[a-z][a-z0-9_]{0,29}$/, "$ and a collection piece's key"), z.number().int().positive()]);
export type CollectionRef = z.infer<typeof collectionRef>;
const label = z.string().trim().min(1).max(80);
/** When a pin matters most: a weekday (0 = Sunday) and part of the day (attune's: 0 night, 1 morning, 2 afternoon, 3 evening). */
export const pinWhen = z.object({ weekday: z.number().int().min(0).max(6), part: z.number().int().min(0).max(3) });

/**
 * What generated code may ask for. Nothing that leaves the app (email, the portal, notifications to others,
 * sharing files), nothing about access, nobody else's data: those can't be written down here at all.
 * - `read`: one list's fields and entries; `add`: add entries to it;
 * - `change`: change or delete its entries (the person confirms each one, since it's hard to undo);
 * - `ask`: ask the person's AI model with text the code gives it;
 * - `store`: keep the prototype's own small notes (encrypted, for this prototype only).
 */
export const capability = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read"), collection: collectionRef }),
  z.object({ kind: z.literal("add"), collection: collectionRef }),
  z.object({ kind: z.literal("change"), collection: collectionRef }),
  z.object({ kind: z.literal("ask") }),
  z.object({ kind: z.literal("store") }),
]);
export type Capability = z.infer<typeof capability>;
/** A capability as granted at install: lists by their real id. */
export const grant = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read"), collectionId: z.number() }),
  z.object({ kind: z.literal("add"), collectionId: z.number() }),
  z.object({ kind: z.literal("change"), collectionId: z.number() }),
  z.object({ kind: z.literal("ask") }),
  z.object({ kind: z.literal("store") }),
]);
export type Grant = z.infer<typeof grant>;

export const pieceDto = z.discriminatedUnion("kind", [
  /** A list of the person's own (the collections module), with fields as data. */
  z.object({ kind: z.literal("collection"), key, name: z.string().trim().min(1).max(100), fields: formFields.min(1).max(20) }),
  /** A form to add to a list from the prototype's page. */
  z.object({ kind: z.literal("quickAdd"), collection: collectionRef }),
  /** The latest entries of a list. */
  z.object({ kind: z.literal("list"), collection: collectionRef, label, limit: z.number().int().min(1).max(50) }),
  /** Entries added per day, week or month over the last `span` of them. */
  z.object({
    kind: z.literal("chart"),
    collection: collectionRef,
    label,
    by: z.enum(["day", "week", "month"]),
    span: z.number().int().min(2).max(52),
  }),
  /** A question to the person's AI model, with a list's entries when it names one (sent only when they ask). */
  z.object({ kind: z.literal("prompt"), key, label, text: z.string().trim().min(1).max(2000), collection: collectionRef.optional() }),
  /** Text the person keeps on the page (goals, notes), starting as `text`. */
  z.object({ kind: z.literal("note"), key, label, text: z.string().max(5000) }),
  /** A reminder on some weekdays at a time, in the person's time zone, shown in the app (and sent, where the app can). */
  z.object({
    kind: z.literal("reminder"),
    text: z.string().trim().min(1).max(200),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
  }),
  /** The prototype's page pinned on the home page (attune), first at `when` if given. */
  z.object({ kind: z.literal("pin"), when: pinWhen.nullable() }),
  /** Generated code: an HTML fragment with inline script and style, run in a sandboxed frame (`./frame`). */
  z.object({ kind: z.literal("app"), html: z.string().min(1).max(200_000), capabilities: z.array(capability).max(20) }),
]);
export type Piece = z.infer<typeof pieceDto>;
export type PieceKind = Piece["kind"];
export const PIECE_KINDS = ["collection", "quickAdd", "list", "chart", "prompt", "note", "reminder", "pin", "app"] as const satisfies readonly PieceKind[];

const refsOf = (p: Piece): CollectionRef[] =>
  p.kind === "app"
    ? p.capabilities.flatMap((c) => ("collection" in c ? [c.collection] : []))
    : "collection" in p && p.collection !== undefined
      ? [p.collection]
      : [];

export const bundleDto = z
  .object({
    title: z.string().trim().min(1).max(80),
    /** What it's for, in a sentence or two, in the person's language. */
    description: z.string().trim().max(500),
    pieces: z.array(pieceDto).min(1).max(20),
  })
  .superRefine((b, ctx) => {
    const keys = new Set<string>();
    const lists = new Set<string>();
    b.pieces.forEach((p, i) => {
      if ("key" in p) {
        if (keys.has(p.key)) ctx.addIssue({ code: "custom", message: `the key "${p.key}" is used twice`, path: ["pieces", i, "key"] });
        keys.add(p.key);
        if (p.kind === "collection") lists.add(`$${p.key}`);
      }
    });
    b.pieces.forEach((p, i) => {
      for (const ref of refsOf(p))
        if (typeof ref === "string" && !lists.has(ref))
          ctx.addIssue({ code: "custom", message: `"${ref}" isn't a collection piece's key`, path: ["pieces", i, "collection"] });
    });
    const count = (k: PieceKind) => b.pieces.filter((p) => p.kind === k).length;
    if (count("app") > 1) ctx.addIssue({ code: "custom", message: "at most one app piece", path: ["pieces"] });
    if (count("pin") > 1) ctx.addIssue({ code: "custom", message: "at most one pin", path: ["pieces"] });
    if (count("reminder") > 3) ctx.addIssue({ code: "custom", message: "at most three reminders", path: ["pieces"] });
    if (count("collection") > 5) ctx.addIssue({ code: "custom", message: "at most five lists", path: ["pieces"] });
  });
export type Bundle = z.infer<typeof bundleDto>;

/** Tier 2 when it has code; otherwise composed of data only (tier 1). */
export const tierOf = (b: Bundle): "bundle" | "code" => (b.pieces.some((p) => p.kind === "app") ? "code" : "bundle");
export const appOf = (b: Bundle) => b.pieces.find((p): p is Extract<Piece, { kind: "app" }> => p.kind === "app");

/** The existing lists a bundle uses (by id), which must be the person's own at install. */
export const existingLists = (b: Bundle): number[] => [...new Set(b.pieces.flatMap(refsOf).filter((r): r is number => typeof r === "number"))];

/** A list ref to its id, once the bundle's own lists exist (`ids`: piece key to collection id). */
export function resolveRef(ref: CollectionRef, ids: Readonly<Record<string, number>>): number | undefined {
  return typeof ref === "number" ? ref : ids[ref.slice(1)];
}

/** The capabilities an app piece asks for, with lists resolved: what the person grants at install. */
export function grantsFor(b: Bundle, ids: Readonly<Record<string, number>>): Grant[] {
  const out: Grant[] = [];
  const seen = new Set<string>();
  for (const c of appOf(b)?.capabilities ?? []) {
    const g: Grant | undefined =
      c.kind === "ask" || c.kind === "store"
        ? { kind: c.kind }
        : (() => {
            const id = resolveRef(c.collection, ids);
            return id === undefined ? undefined : { kind: c.kind, collectionId: id };
          })();
    if (!g) continue;
    const k = JSON.stringify(g);
    if (!seen.has(k)) (out.push(g), seen.add(k));
  }
  return out;
}

/**
 * The session policy a prototype's calls carry (module-host's caller `session`): the most it may do in other
 * modules, scoped to the lists it was granted. The host checks it on top of the person's own rights, at every hop.
 */
export function statementsFor(grants: readonly Grant[]): PolicyStatement[] {
  const actions = {
    read: ["collections:get", "collections:entries"],
    add: ["collections:get", "collections:add"],
    change: ["collections:edit", "collections:removeEntry"],
  };
  return grants.flatMap((g) =>
    g.kind === "ask" || g.kind === "store"
      ? []
      : [{ effect: "allow" as const, actions: actions[g.kind], resources: [`collections:collection/${g.collectionId}`] }],
  );
}

/** Which grant a bridge operation needs. */
export const BRIDGE_OPS = {
  collection: "read",
  entries: "read",
  add: "add",
  edit: "change",
  remove: "change",
  ask: "ask",
  load: "store",
  save: "store",
} as const satisfies Record<string, Grant["kind"]>;
export type BridgeOp = keyof typeof BRIDGE_OPS;
/** Operations the person confirms each time: they're hard to undo. */
export const CONFIRM_OPS: readonly BridgeOp[] = ["edit", "remove"];

/** Made-up entries for a preview, so a sketch can be tried before anything is stored. */
export function sampleEntries(fields: readonly FormField[], n = 3, today = new Date()): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const choices = f.choices ?? [];
      switch (f.kind) {
        case "text":
          out[f.key] = `${f.label} ${i + 1}`;
          break;
        case "longText":
          out[f.key] = `${f.label} …`;
          break;
        case "number":
          out[f.key] = (i + 1) * 2;
          break;
        case "date":
          out[f.key] = new Date(today.getTime() - i * 3 * 86_400_000).toISOString().slice(0, 10);
          break;
        case "choice":
          if (choices.length) out[f.key] = choices[i % choices.length]!;
          break;
        case "multiChoice":
          if (choices.length) out[f.key] = [choices[i % choices.length]!];
          break;
        case "yesNo":
          out[f.key] = i % 2 === 0;
          break;
        default:
          break;
      }
    }
    return out;
  });
}
