import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defineAutomation, say, type Label } from "@hakeee/module-kit/automation";
import { defaultOrgOf, mentions } from "@hakeee/module-kit";
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, type SQL } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { pushContract, type Preferences, type QuietHours } from "./contract.js";
import * as schema from "./schema.js";

const { pushVapid, pushSubscription, pushNotification, pushPreference, pushQuiet } = schema;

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
  /**
   * The kinds of notification the app sends (`notify({ kind })`), with their defaults; people choose their
   * channels per kind. `general` (everything without a kind) is always there.
   */
  kinds?: Readonly<Record<string, NotificationKind>>;
  /** Emails a notification to these people (the app knows their addresses). Without it there's no email channel. */
  email?: (
    call: Caller,
    message: { userIds: number[]; title: string; body: string; url?: string; kind: string; language: string },
  ) => unknown | Promise<unknown>;
  /**
   * People's languages (the profile module's `languages` query, asked as the sender), so a notification given per language
   * (`{ en, cs }`) is written in each person's. Without it, and for anyone it leaves out, English.
   */
  languageOf?: (call: Caller, userIds: number[]) => readonly { userId: number; language: string }[] | Promise<readonly { userId: number; language: string }[]>;
  /** Privacy: the app's client subject (`client:<id>`), whose name is erased from colleagues' notifications. Default `client`. */
  clientSubject?: string;
}

/** Accents and case ignored. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Whether `text` names `name` in full, as whole words ("Anna Malá" isn't in "Hanna Malá"). */
export function namesInFull(text: string, name: string): boolean {
  const wanted = fold(name.trim()).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return wanted.length > 0 && new RegExp(`(^|[^\\p{L}\\p{N}])${wanted}($|[^\\p{L}\\p{N}])`, "u").test(fold(text));
}

/** How long one push service may take before that browser counts as failed this time. */
const PUSH_TIMEOUT_MS = 10_000;
/** Browsers sent to at once. */
const PUSH_PARALLEL = 20;

export interface NotificationKind {
  label: Label;
  /** Defaults until a person changes them: in the app and browser pushes on, email off. */
  inbox?: boolean;
  push?: boolean;
  email?: boolean;
}

/** Whether `now` falls in quiet hours (which may run past midnight) in their time zone. */
export function inQuietHours(quiet: QuietHours, now: number): boolean {
  let hm: string;
  try {
    hm = new Intl.DateTimeFormat("en-GB", { timeZone: quiet.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(now));
  } catch {
    return false;
  }
  return quiet.from <= quiet.to ? hm >= quiet.from && hm < quiet.to : hm >= quiet.from || hm < quiet.to;
}

export function createPushServer(options: PushOptions) {
  const now = options.now ?? Date.now;
  const orgOf = defaultOrgOf;
  const keepReadMs = (options.keepReadDays ?? 90) * 86_400_000;
  const kinds: Record<string, NotificationKind> = { general: { label: { en: "Everything else", cs: "Vše ostatní" } }, ...options.kinds };
  const defaultsOf = (kind: string) => {
    const k = kinds[kind] ?? kinds.general!;
    return { inbox: k.inbox ?? true, push: k.push ?? true, email: !!options.email && (k.email ?? false) };
  };
  return defineServerModule({
    contract: pushContract,
    schema,
    // The VAPID key pair is the install's; a subscription is a person's browser, which gets
    // notifications from every organization they belong to.
    globalTables: ["push_vapid", "push_subscription", "push_quiet"],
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
              {
                key: "kind",
                label: L("Kind (people's preferences decide how)", "Druh (jak, rozhodnou nastavení lidí)"),
                kind: "choice",
                choices: Object.entries(kinds).map(([value, k]) => ({ value, label: k.label })),
              },
            ],
            returns: [{ path: "sent", label: L("Browsers reached", "Zasažené prohlížeče"), kind: "number" }],
            run: async (call, p) => {
              const url = typeof p.url === "string" && p.url.startsWith("/") ? p.url : undefined;
              const result = await notify(call, {
                userIds: (p.people as number[]).slice(0, 1000),
                title: String(p.title).slice(0, 120),
                body: String(p.body ?? "").slice(0, 500),
                ...(url ? { url: url.slice(0, 500) } : {}),
                ...(typeof p.kind === "string" ? { kind: p.kind } : {}),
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
                  timeout: PUSH_TIMEOUT_MS,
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
      const quietOf = (userId: number): QuietHours | null => {
        const q = db.select().from(pushQuiet).where(eq(pushQuiet.userId, userId)).get();
        return q ? { from: q.from, to: q.to, timeZone: q.timeZone } : null;
      };
      /** Each person's channels for a kind in an org: what they chose, else the kind's defaults. */
      const channelsOf = (orgId: number, userIds: readonly number[], kind: string) => {
        const rows = userIds.length
          ? db
              .select()
              .from(pushPreference)
              .where(and(eq(pushPreference.orgId, orgId), eq(pushPreference.kind, kind), inArray(pushPreference.userId, [...userIds])))
              .all()
          : [];
        return new Map(
          userIds.map((u) => {
            const r = rows.find((x) => x.userId === u);
            const d = defaultsOf(kind);
            return [u, r ? { inbox: r.inbox, push: r.push, email: r.email && !!options.email } : d];
          }),
        );
      };
      const preferencesOf = (call: Caller, language: string): Preferences => ({
        kinds: Object.entries(kinds).map(([key, k]) => ({
          key,
          label: say(k.label, language),
          ...channelsOf(orgOf(call), [call.userId], key).get(call.userId)!,
        })),
        emailAvailable: !!options.email,
        quiet: quietOf(call.userId),
      });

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
          const preferences = db.select().from(pushPreference).where(eq(pushPreference.userId, userId)).all();
          const quiet = db.select().from(pushQuiet).where(eq(pushQuiet.userId, userId)).get();
          if (!devices(userId) && !notifications.length && !preferences.length && !quiet) return undefined;
          return {
            pushDevices: devices(userId),
            notifications,
            ...(preferences.length ? { preferences: preferences.map(({ kind, inbox, push, email }) => ({ kind, inbox, push, email })) } : {}),
            ...(quiet ? { quietHours: { from: quiet.from, to: quiet.to, timeZone: quiet.timeZone } } : {}),
          };
        },
        erase: (_call, userId) => {
          db.delete(pushPreference).where(eq(pushPreference.userId, userId)).run();
          db.delete(pushQuiet).where(eq(pushQuiet.userId, userId)).run();
          return {
            removed: db.delete(pushSubscription).where(eq(pushSubscription.userId, userId)).run().changes,
            notifications: db.delete(pushNotification).where(eq(pushNotification.userId, userId)).run().changes,
          };
        },
      });

      // Colleagues' notifications name clients ("Booking request: Anna Malá", a handed-over lesson): erased with the client.
      // Those naming them in full go; those with one of their names are listed for a person to look at.
      ctx.privacy.handle(options.clientSubject ?? "client", {
        erase: (call, _clientId, { terms }) => {
          const [name, ...words] = terms;
          if (!name) return undefined;
          const rows = db
            .select({ id: pushNotification.id, title: pushNotification.title, body: pushNotification.body })
            .from(pushNotification)
            .where(eq(pushNotification.orgId, orgOf(call)))
            .all();
          const named = rows.filter((r) => namesInFull(`${r.title}\n${r.body}`, name)).map((r) => r.id);
          for (let i = 0; i < named.length; i += 500)
            db.delete(pushNotification)
              .where(inArray(pushNotification.id, named.slice(i, i + 500)))
              .run();
          const review = rows.flatMap((r) => {
            const excerpt = named.includes(r.id) || !words.length ? undefined : mentions(`${r.title} · ${r.body}`, words);
            return excerpt ? [{ what: "A notification", ref: `notification:${r.id}`, excerpt }] : [];
          });
          return named.length || review.length ? { removed: named.length, ...(review.length ? { review } : {}) } : undefined;
        },
      });

      return {
        queries: {
          automation: automation.catalog,
          publicKey: () => ({ key: ready().keys.publicKey }),
          mine: (call) => ({ devices: devices(call.userId) }),
          preferences: (call, { language }) => preferencesOf(call, language ?? "en"),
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
          savePreferences: (call, { kinds: wanted, quiet }) => {
            for (const k of wanted ?? []) {
              if (!(k.key in kinds)) throw new OperationError(400, `no kind "${k.key}"`);
              const values = { inbox: k.inbox, push: k.push, email: k.email && !!options.email };
              db.insert(pushPreference)
                .values({ orgId: orgOf(call), userId: call.userId, kind: k.key, ...values })
                .onConflictDoUpdate({ target: [pushPreference.orgId, pushPreference.userId, pushPreference.kind], set: values })
                .run();
            }
            if (quiet === null) db.delete(pushQuiet).where(eq(pushQuiet.userId, call.userId)).run();
            else if (quiet) {
              try {
                new Intl.DateTimeFormat("en", { timeZone: quiet.timeZone });
              } catch {
                throw new OperationError(400, `unknown time zone "${quiet.timeZone}"`);
              }
              db.insert(pushQuiet)
                .values({ userId: call.userId, ...quiet })
                .onConflictDoUpdate({ target: pushQuiet.userId, set: quiet })
                .run();
            }
            return preferencesOf(call, "en");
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
        {
          userIds,
          title,
          body,
          url,
          tag,
          kind = "general",
          inbox = true,
        }: { userIds: number[]; title: Label; body: Label; url?: string; tag?: string; kind?: string; inbox?: boolean },
      ) {
        const orgId = orgOf(call);
        const at = now();
        const people = [...new Set(userIds)];
        // Each person reads it in their language (only asked when there's more than one text).
        const languages = new Map<number, string>();
        if ((typeof title !== "string" || typeof body !== "string") && options.languageOf)
          for (const { userId, language } of await options.languageOf(call, people)) languages.set(userId, language);
        const languageOf = (userId: number) => languages.get(userId) ?? "en";
        const textOf = (userId: number) => ({ title: say(title, languageOf(userId)), body: say(body, languageOf(userId)) });
        const wants = channelsOf(orgId, people, kind in kinds ? kind : "general");
        const toInbox = inbox ? people.filter((u) => wants.get(u)!.inbox) : [];
        // Quiet hours hold back browser pushes only; the inbox keeps it for later.
        const toPush = people.filter((u) => wants.get(u)!.push && !(quietOf(u) && inQuietHours(quietOf(u)!, at)));
        const toEmail = people.filter((u) => wants.get(u)!.email);
        if (toInbox.length) {
          // Read notifications past their time go when new ones come, so the inbox doesn't grow forever.
          db.delete(pushNotification)
            .where(and(inArray(pushNotification.userId, toInbox), lt(pushNotification.readAt, at - keepReadMs)))
            .run();
          db.insert(pushNotification)
            .values(toInbox.map((userId) => ({ orgId, userId, ...textOf(userId), url: url ?? null, tag: tag ?? null, createdAt: at })))
            .run();
          // Each recipient's bell refreshes at once (their open tabs), not only the sender's.
          await ctx.emit(call, "inboxChanged", {}, { liveTo: toInbox });
        }
        let emailed = 0;
        if (toEmail.length && options.email) {
          // One email per language.
          for (const language of new Set(toEmail.map(languageOf))) {
            const group = toEmail.filter((u) => languageOf(u) === language);
            await options.email(call, { userIds: group, ...textOf(group[0]!), ...(url ? { url } : {}), kind, language });
          }
          emailed = toEmail.length;
        }
        const { sender } = ready();
        const subs = toPush.length ? db.select().from(pushSubscription).where(inArray(pushSubscription.userId, toPush)).all() : [];
        const payloadOf = (userId: number) => JSON.stringify({ ...textOf(userId), ...(url ? { url } : {}), ...(tag ? { tag } : {}) });
        const result = { sent: 0, removed: 0, failed: 0, emailed };
        // Several browsers at once, each with a timeout: a slow push service mustn't hold up whatever caused the notification.
        const deliver = async (s: (typeof subs)[number]) => {
          try {
            await sender.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payloadOf(s.userId));
            db.update(pushSubscription).set({ lastOkAt: now() }).where(eq(pushSubscription.id, s.id)).run();
            result.sent++;
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) {
              db.delete(pushSubscription).where(eq(pushSubscription.id, s.id)).run();
              result.removed++;
            } else result.failed++;
          }
        };
        for (let i = 0; i < subs.length; i += PUSH_PARALLEL) await Promise.all(subs.slice(i, i + PUSH_PARALLEL).map(deliver));
        return result;
      }
    },
  });
}
