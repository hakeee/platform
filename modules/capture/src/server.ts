import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type CallContext, type Caller } from "@hakeee/module-host/server";
import { iso, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { say, type Label } from "@hakeee/module-kit/automation";
import { seal } from "@hakeee/vault-service/seal";
import { and, count, desc, eq, inArray, lt } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { captureContract, SEAL_CONTEXT, sealedEntry, type Entry } from "./contract.js";
import * as schema from "./schema.js";

const { captureEntry, captureKey, captureReceived, captureSealed } = schema;
type EntryRow = typeof captureEntry.$inferSelect;
const TEXT = "capture.entry.text";
/** How long a received entry's device id is remembered: far longer than a device takes to resend after a lost reply. */
const RECEIVED_MS = 30 * 86_400_000;
const L = (en: string, cs: string): Label => ({ en, cs });

export interface CaptureOptions extends ModuleOptions {
  /** What an entry can be, in the order to offer them; the first is the default. Default one kind, `thought`. */
  kinds?: Readonly<Record<string, Label>>;
  /** Sealed entries waiting for one person at most (they arrive without the vault, so this bounds them). Default 1000. */
  maxWaiting?: number;
}

export function createCaptureServer(options: CaptureOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const kinds: Readonly<Record<string, Label>> = options.kinds ?? { thought: L("Thought", "Myšlenka") };
  const kindKeys = Object.keys(kinds);
  if (!kindKeys.length) throw new Error("capture: at least one kind");
  for (const k of kindKeys) if (!/^[a-z][a-z0-9-]*$/.test(k)) throw new Error(`capture: kind "${k}" must be lowercase letters, digits and dashes`);
  const maxWaiting = options.maxWaiting ?? 1000;
  const kindOf = (k: string | undefined) => (k && kindKeys.includes(k) ? k : kindKeys[0]!);

  return defineServerModule({
    contract: captureContract,
    schema,
    globalTables: ["capture_key", "capture_received"],
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const toDto = (call: CallContext, r: EntryRow): Entry => ({
        id: r.id,
        kind: r.kind,
        text: call.vault.decryptString(TEXT, r.text),
        status: r.status,
        capturedAt: iso(r.capturedAt),
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
      });
      const mine = (call: Caller) => and(eq(captureEntry.orgId, orgOf(call)), eq(captureEntry.userId, call.userId));
      const entryFor = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(captureEntry)
          .where(and(mine(call), eq(captureEntry.id, id)))
          .get();
        if (!row) throw new OperationError(404, "no such entry");
        return row;
      };
      const waitingOf = (call: Caller) =>
        db
          .select({ n: count() })
          .from(captureSealed)
          .where(and(eq(captureSealed.orgId, orgOf(call)), eq(captureSealed.userId, call.userId)))
          .get()!.n;
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      /** Keeps sealed entries until the person unlocks. A device id received before is a resend after a lost reply: kept once. */
      const receive = (call: Caller, items: readonly { clientId: string; sealed: Buffer }[]) => {
        if (waitingOf(call) + items.length > maxWaiting) throw new OperationError(429, "too many entries waiting: unlock to open them first");
        const t = now();
        db.delete(captureReceived)
          .where(lt(captureReceived.receivedAt, t - RECEIVED_MS))
          .run();
        let accepted = 0;
        for (const { clientId, sealed } of items) {
          // Received before means waiting, opened, deleted since, or taken by another module (a journal).
          accepted += db.transaction((tx) => {
            const fresh = tx.insert(captureReceived).values({ userId: call.userId, clientId, receivedAt: t }).onConflictDoNothing().run().changes;
            if (!fresh) return 0;
            return tx
              .insert(captureSealed)
              .values({ orgId: orgOf(call), userId: call.userId, clientId, sealed, receivedAt: t })
              .onConflictDoNothing()
              .run().changes;
          });
        }
        if (accepted) void changed(call);
        return { accepted, waiting: waitingOf(call) };
      };

      ctx.privacy.handle("user", {
        export: (call, userId) => {
          const entries = db.select().from(captureEntry).where(eq(captureEntry.userId, userId)).all();
          const sealed = db.select({ n: count() }).from(captureSealed).where(eq(captureSealed.userId, userId)).get()!.n;
          if (!entries.length && !sealed) return undefined;
          // Encrypted with the person's vault: readable only when they export their own data, unlocked.
          const own = call.vault && call.userId === userId;
          return {
            entries: own ? entries.map((r) => ({ ...toDto(call as CallContext, r), orgId: r.orgId })) : entries.length,
            waitingToBeOpened: sealed,
          };
        },
        erase: (_call, userId) => ({
          removed:
            db.delete(captureEntry).where(eq(captureEntry.userId, userId)).run().changes +
            db.delete(captureSealed).where(eq(captureSealed.userId, userId)).run().changes +
            db.delete(captureKey).where(eq(captureKey.userId, userId)).run().changes +
            db.delete(captureReceived).where(eq(captureReceived.userId, userId)).run().changes,
        }),
      });

      return {
        queries: {
          sealKey: (call) => {
            const row = db.select().from(captureKey).where(eq(captureKey.userId, call.userId)).get();
            return { publicKey: row ? row.publicKey.toString("base64") : null };
          },
          pending: (call) => ({ waiting: waitingOf(call) }),
          kinds: (_call, { language = "en" }) => kindKeys.map((key) => ({ key, label: say(kinds[key]!, language) })),
          list: (call, { status, kind, limit = 200 }) =>
            db
              .select()
              .from(captureEntry)
              .where(and(mine(call), status ? eq(captureEntry.status, status) : undefined, kind ? eq(captureEntry.kind, kind) : undefined))
              .orderBy(desc(captureEntry.capturedAt), desc(captureEntry.id))
              .limit(limit)
              .all()
              .map((r) => toDto(call, r)),
          get: (call, { ids }) =>
            ids.length
              ? db
                  .select()
                  .from(captureEntry)
                  .where(and(mine(call), inArray(captureEntry.id, ids)))
                  .all()
                  .map((r) => toDto(call, r))
              : [],
        },
        commands: {
          drop: (call, { entries }) =>
            receive(
              call,
              entries.map((e) => {
                const sealed = Buffer.from(e.sealed, "base64");
                // A sealed box is a version byte, a 32-byte key and at least an authentication tag.
                if (sealed.length < 49 || sealed[0] !== 0x01) throw new OperationError(400, "not a sealed entry");
                return { clientId: e.id, sealed };
              }),
            ),
          write: async (call, { id, entry }) => {
            const key = db.select().from(captureKey).where(eq(captureKey.userId, call.userId)).get();
            if (!key) throw new OperationError(409, "no sealing key yet: unlock once");
            const sealed = Buffer.from(await seal(key.publicKey, SEAL_CONTEXT, JSON.stringify(entry)));
            return receive(call, [{ clientId: id, sealed }]);
          },
          settle: async (call) => {
            const publicKey = Buffer.from(await call.vault.sealPublicKey());
            db.insert(captureKey)
              .values({ userId: call.userId, publicKey, updatedAt: now() })
              .onConflictDoUpdate({ target: captureKey.userId, set: { publicKey, updatedAt: now() } })
              .run();
            // Every org's: they're the person's own, and each entry stays in the org it was sent in.
            const rows = db.select().from(captureSealed).where(eq(captureSealed.userId, call.userId)).all();
            let opened = 0;
            let failed = 0;
            for (const row of rows) {
              let entry;
              try {
                entry = sealedEntry.parse(JSON.parse(await call.vault.unsealString(SEAL_CONTEXT, row.sealed)));
              } catch {
                // Sealed to another key (another person on a shared device) or broken: it can never be opened here.
                db.delete(captureSealed).where(eq(captureSealed.id, row.id)).run();
                failed++;
                continue;
              }
              const t = now();
              const at = Date.parse(entry.capturedAt);
              const capturedAt = Number.isFinite(at) && at <= t + 86_400_000 ? at : row.receivedAt;
              const created = db.transaction((tx) => {
                tx.delete(captureSealed).where(eq(captureSealed.id, row.id)).run();
                return tx
                  .insert(captureEntry)
                  .values({
                    orgId: row.orgId,
                    userId: call.userId,
                    clientId: row.clientId,
                    kind: kindOf(entry.kind),
                    text: call.vault.encryptString(TEXT, entry.text),
                    capturedAt,
                    createdAt: t,
                    updatedAt: t,
                  })
                  .onConflictDoNothing()
                  .returning()
                  .get();
              });
              if (!created) continue;
              opened++;
              await ctx.emit({ ...call, orgId: row.orgId }, "captured", {
                orgId: row.orgId,
                entryId: created.id,
                kind: created.kind,
                capturedAt: iso(capturedAt),
              });
            }
            if (opened || failed) changed(call);
            return { opened, failed, publicKey: publicKey.toString("base64") };
          },
          update: (call, { id, text, kind, status }) => {
            entryFor(call, id);
            if (kind !== undefined && !kindKeys.includes(kind)) throw new OperationError(400, `no kind "${kind}"`);
            db.update(captureEntry)
              .set({
                ...(text !== undefined ? { text: call.vault.encryptString(TEXT, text) } : {}),
                ...(kind !== undefined ? { kind } : {}),
                ...(status !== undefined ? { status } : {}),
                updatedAt: now(),
              })
              .where(eq(captureEntry.id, id))
              .run();
            changed(call);
            return toDto(call, entryFor(call, id));
          },
          remove: (call, { id }) => {
            const removed = db
              .delete(captureEntry)
              .where(and(mine(call), eq(captureEntry.id, id)))
              .run().changes;
            if (removed) changed(call);
            return { removed: removed > 0 };
          },
        },
      };
    },
  });
}
