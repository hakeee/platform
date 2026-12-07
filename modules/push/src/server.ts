import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { and, eq, inArray } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { pushContract } from "./contract.js";
import * as schema from "./schema.js";

const { pushVapid, pushSubscription } = schema;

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
}

export function createPushServer(options: PushOptions) {
  const now = options.now ?? Date.now;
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
            run: async (_call, p) => {
              const url = typeof p.url === "string" && p.url.startsWith("/") ? p.url : undefined;
              const result = await notify({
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

      ctx.privacy.handle("user", {
        export: (_call, userId) => (devices(userId) ? { pushDevices: devices(userId) } : undefined),
        erase: (_call, userId) => ({ removed: db.delete(pushSubscription).where(eq(pushSubscription.userId, userId)).run().changes }),
      });

      return {
        queries: {
          automation: automation.catalog,
          publicKey: () => ({ key: ready().keys.publicKey }),
          mine: (call) => ({ devices: devices(call.userId) }),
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
          automate: automation.automate,
          notify: (_call, input) => notify(input),
        },
      };
      async function notify({ userIds, title, body, url, tag }: { userIds: number[]; title: string; body: string; url?: string; tag?: string }) {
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
