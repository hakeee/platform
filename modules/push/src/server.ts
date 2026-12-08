import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { defaultOrgOf } from "@hakeee/module-kit";
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, type SQL } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { pushContract } from "./contract.js";
import * as schema from "./schema.js";

const { pushVapid, pushSubscription, pushNotification } = schema;

/**
 * The push services browsers use (Chrome/Edge via FCM, Firefox, Safari, Windows). The server posts to the
 * endpoint, so any other URL would let a user make it call anywhere.
 */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];
export function isPushService(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
  return PUSH_HOSTS.some((h) => (h.startsWith(".") ? url.hostname.endsWith(h) : url.hostname === h));
}

export interface PushSender {
  /** Delivers one payload; throws with `statusCode` 404/410 when the subscription is gone. */
  send(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string): Promise<void>;
}

export interface PushOptions {
  /** `mailto:` or https URL the push services can contact. */
  subject: string;
  /** VAPID keys; generated and stored on first start when left out. */
  vapid?: { publicKey: string; privateKey: string };
  /** For tests: replaces web-push. */
  sender?: (keys: { publicKey: string; privateKey: string }) => PushSender;
  now?: () => number;
  /** Days a read notification stays in the inbox; default 90. Unread ones stay until read or removed. */
  keepReadDays?: number;
}

export function createPushServer(options: PushOptions) {
  const now = options.now ?? Date.now;
  const orgOf = defaultOrgOf;
  const keepReadMs = (options.keepReadDays ?? 90) * 86_400_000;
  return defineServerModule({
    contract: pushContract,
    schema,
    // The VAPID key pair is the install's; a subscription is a person's browser, which gets
    // notifications from every organization they belong to.
    globalTables: ["push_vapid", "push_subscription"],
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const L = (en: string, cs: string): Label => ({ en, cs });
      const automation = defineAutomation<Caller>({
        actions: {
          notify: {
            label: L("Notify people (their browsers)", "Upozornit lidi (v prohlížeči)"),
            params: [
              { key: "people", label: L("People", "Komu"), kind: "people", required: true },
              { key: "title", label: L("Title", "Nadpis"), kind: "text", required: true },
              { key: "body", label: L("Text", "Text"), kind: "longText" },
              { key: "url", label: L("Link (a path in the app)", "Odkaz (cesta v aplikaci)"), kind: "text" },
            ],
            returns: [{ path: "sent", label: L("Browsers reached", "Zasažené prohlížeče"), kind: "number" }],
            run: async (call, p) => {
              const url = typeof p.url === "string" && p.url.startsWith("/") ? p.url : undefined;
              const result = await notify(call, {
                userIds: (p.people as number[]).slice(0, 1000),
                title: String(p.title).slice(0, 120),
                body: String(p.body ?? "").slice(0, 500),
                ...(url ? { url: url.slice(0, 500) } : {}),
              });
              return { sent: result.sent };
            },
          },
        },
      });
      let keys = options.vapid;
      let sender: PushSender | undefined;
      const ready = () => {
        if (!keys) {
          const row = db.select().from(pushVapid).where(eq(pushVapid.id, 1)).get();
          if (row) keys = { publicKey: row.publicKey, privateKey: row.privateKey };
          else {
            keys = generateVAPIDKeys();
            db.insert(pushVapid)
              .values({ id: 1, ...keys })
              .run();
          }
        }
        sender ??= options.sender
          ? options.sender(keys)
          : {
              send: async (sub, payload) => {
                await sendNotification(sub, payload, {
                  TTL: 3600,
                  vapidDetails: { subject: options.subject, publicKey: keys!.publicKey, privateKey: keys!.privateKey },
                });
              },
            };
        return { keys, sender };
      };
      const devices = (userId: number) => db.select({ id: pushSubscription.id }).from(pushSubscription).where(eq(pushSubscription.userId, userId)).all().length;

      const mineIn = (call: Caller): SQL => and(eq(pushNotification.userId, call.userId), eq(pushNotification.orgId, orgOf(call)))!;
      const unread = (call: Caller) =>
        db
          .select({ n: count() })
          .from(pushNotification)
          .where(and(mineIn(call), isNull(pushNotification.readAt)))
          .get()!.n;
      const changed = (call: Caller) => ctx.emit(call, "inboxChanged", {});

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const notifications = db
            .select({
              title: pushNotification.title,
              body: pushNotification.body,
              url: pushNotification.url,
              createdAt: pushNotification.createdAt,
              readAt: pushNotification.readAt,
            })
            .from(pushNotification)
            .where(eq(pushNotification.userId, userId))
            .orderBy(pushNotification.id)
            .all();
          if (!devices(userId) && !notifications.length) return undefined;
          return { pushDevices: devices(userId), notifications };
        },
        erase: (_call, userId) => ({
          removed: db.delete(pushSubscription).where(eq(pushSubscription.userId, userId)).run().changes,
          notifications: db.delete(pushNotification).where(eq(pushNotification.userId, userId)).run().changes,
        }),
      });

      return {
        queries: {
          automation: automation.catalog,
          publicKey: () => ({ key: ready().keys.publicKey }),
          mine: (call) => ({ devices: devices(call.userId) }),
          inbox: (call, { limit, before, unread: onlyUnread }) => {
            const rows = db
              .select()
              .from(pushNotification)
              .where(
                and(mineIn(call), before !== undefined ? lt(pushNotification.id, before) : undefined, onlyUnread ? isNull(pushNotification.readAt) : undefined),
              )
              .orderBy(desc(pushNotification.id))
              .limit(limit + 1)
              .all();
            return {
              items: rows.slice(0, limit).map(({ id, title, body, url, tag, createdAt, readAt }) => ({ id, title, body, url, tag, createdAt, readAt })),
              unread: unread(call),
              more: rows.length > limit,
            };
          },
        },
        commands: {
          subscribe: (call, { endpoint, keys: k }) => {
            if (!isPushService(endpoint)) throw new OperationError(400, "not a browser push service");
            // A browser that was someone else's (shared computer) now belongs to this user.
            db.insert(pushSubscription)
              .values({ userId: call.userId, endpoint, p256dh: k.p256dh, auth: k.auth, createdAt: now() })
              .onConflictDoUpdate({ target: pushSubscription.endpoint, set: { userId: call.userId, p256dh: k.p256dh, auth: k.auth } })
              .run();
            return { devices: devices(call.userId) };
          },
          unsubscribe: (call, { endpoint }) => {
            db.delete(pushSubscription)
              .where(and(eq(pushSubscription.endpoint, endpoint), eq(pushSubscription.userId, call.userId)))
              .run();
            return { devices: devices(call.userId) };
          },
          markRead: async (call, input) => {
            const which = "ids" in input ? inArray(pushNotification.id, input.ids) : undefined;
            const changes = db
              .update(pushNotification)
              .set({ readAt: now() })
              .where(and(mineIn(call), isNull(pushNotification.readAt), which))
              .run().changes;
            if (changes) await changed(call);
            return { unread: unread(call) };
          },
          remove: async (call, input) => {
            const which = "ids" in input ? inArray(pushNotification.id, input.ids) : isNotNull(pushNotification.readAt);
            const removed = db
              .delete(pushNotification)
              .where(and(mineIn(call), which))
              .run().changes;
            if (removed) await changed(call);
            return { removed, unread: unread(call) };
          },
          automate: automation.automate,
          notify: (call, input) => notify(call, input),
        },
      };
      async function notify(
        call: Caller,
        { userIds, title, body, url, tag, inbox = true }: { userIds: number[]; title: string; body: string; url?: string; tag?: string; inbox?: boolean },
      ) {
        if (inbox) {
          const at = now();
          const orgId = orgOf(call);
          const people = [...new Set(userIds)];
          // Read notifications past their time go when new ones come, so the inbox doesn't grow forever.
          db.delete(pushNotification)
            .where(and(inArray(pushNotification.userId, people), lt(pushNotification.readAt, at - keepReadMs)))
            .run();
          db.insert(pushNotification)
            .values(people.map((userId) => ({ orgId, userId, title, body, url: url ?? null, tag: tag ?? null, createdAt: at })))
            .run();
          if (people.includes(call.userId)) await changed(call);
        }
        const { sender } = ready();
        const subs = db.select().from(pushSubscription).where(inArray(pushSubscription.userId, userIds)).all();
        const payload = JSON.stringify({ title, body, ...(url ? { url } : {}), ...(tag ? { tag } : {}) });
        const result = { sent: 0, removed: 0, failed: 0 };
        for (const s of subs) {
          try {
            await sender.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
            db.update(pushSubscription).set({ lastOkAt: now() }).where(eq(pushSubscription.id, s.id)).run();
            result.sent++;
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) {
              db.delete(pushSubscription).where(eq(pushSubscription.id, s.id)).run();
              result.removed++;
            } else result.failed++;
          }
        }
        return result;
      }
    },
  });
}
