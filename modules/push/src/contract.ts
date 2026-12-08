import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { z } from "zod";

export const subscription = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

/** Props of the "notifications on this device" switch, for an app's settings or profile page. */
export interface PushToggleProps {
  /** The heading; default "Notifications". */
  title?: string;
  /** What the app notifies about, shown under the heading. */
  description?: string;
}

/** Props of the bell for an app's header: unread count, the latest notifications, mark as read. */
export interface NotificationBellProps {
  /** How many to show in the panel; default 8. */
  limit?: number;
  /** How often to look for new ones, in ms; default 30 s. 0 turns it off (they're still fetched on focus). */
  pollMs?: number;
}

export const notificationDto = z.object({
  id: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string().nullable(),
  tag: z.string().nullable(),
  createdAt: z.number(),
  readAt: z.number().nullable(),
});
export type NotificationDto = z.infer<typeof notificationDto>;

/**
 * Web Push: browsers subscribe on their push service (FCM, Mozilla, Apple,
 * Windows) and the server notifies users there. Endpoints must be one of those
 * services over HTTPS, so a subscription can't make the server call anywhere.
 * What to notify about (reminders, new messages) is the app's or another
 * module's business, through `notify`, which also keeps each notification in
 * the person's inbox in the current org, shown by `NotificationBell` and the
 * notifications page.
 */
export const pushContract = defineContract({
  id: "push",
  version: 3,
  queries: {
    /** The VAPID public key the browser subscribes with. */
    publicKey: { input: z.object({}), output: z.object({ key: z.string() }), vault: false },
    /** How many browsers the caller has subscribed. */
    mine: { input: z.object({}), output: z.object({ devices: z.number() }), vault: false },
    /** The caller's notifications in this org, newest first, and how many are unread. */
    inbox: {
      input: z.object({ limit: z.number().int().min(1).max(200).default(50), before: z.number().optional(), unread: z.boolean().optional() }),
      output: z.object({ items: z.array(notificationDto), unread: z.number(), more: z.boolean() }),
      vault: false,
    },
    /** For rules (`createRulesServer({ automation: [pushContract] })`): notifying people. */
    automation: automationQuery,
  },
  commands: {
    subscribe: { input: subscription, output: z.object({ devices: z.number() }), vault: false },
    unsubscribe: { input: z.object({ endpoint: z.string().max(1000) }), output: z.object({ devices: z.number() }), vault: false },
    /** Sends to every browser of these users; gone subscriptions are removed. */
    notify: {
      input: z.object({
        userIds: z.array(z.number()).min(1).max(1000),
        title: z.string().max(120),
        body: z.string().max(500),
        url: z.string().max(500).optional(),
        tag: z.string().max(60).optional(),
        /** Keep it in their inboxes too (default); false for a browser-only nudge. */
        inbox: z.boolean().optional(),
      }),
      output: z.object({ sent: z.number(), removed: z.number(), failed: z.number() }),
      vault: false,
      serverOnly: true,
    },
    /** Marks the caller's notifications read: these ids, or all of them in this org. */
    markRead: {
      input: z.union([z.object({ ids: z.array(z.number()).min(1).max(200) }), z.object({ all: z.literal(true) })]),
      output: z.object({ unread: z.number() }),
      vault: false,
    },
    /** Removes the caller's notifications: these ids, or every read one in this org. */
    remove: {
      input: z.union([z.object({ ids: z.array(z.number()).min(1).max(200) }), z.object({ read: z.literal(true) })]),
      output: z.object({ removed: z.number(), unread: z.number() }),
      vault: false,
    },
    /** Rules' actions: notify people's browsers. */
    automate: automateCommand,
  },
  pages: {
    /** Every notification of the caller in this org: unread first to mark, the rest by date, older ones on demand. */
    notifications: { path: "/notifications", params: z.object({}) },
  },
  components: {
    /**
     * Turns notifications on or off in this browser. The app's service worker
     * shows them: `handlePush(self)` from `@hakeee/module-push/sw`.
     */
    PushToggle: component<PushToggleProps>(),
    /** A bell with the unread count for the app's header; its panel lists the latest and links to the notifications page. */
    NotificationBell: component<NotificationBellProps>(),
  },
  events: {
    /** The caller's inbox changed (read or removed in another tab, or they notified themselves). Others' bells poll. */
    inboxChanged: { payload: z.object({}), live: true, invalidates: ["inbox"] },
  },
});
