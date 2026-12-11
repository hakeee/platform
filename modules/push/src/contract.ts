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

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const quietHours = z.object({ from: clock, to: clock, timeZone: z.string().min(1).max(60) });
export type QuietHours = z.infer<typeof quietHours>;
/** A text, or one per language with `en` always there. */
const text = (max: number) => z.union([z.string().max(max), z.object({ en: z.string().max(max) }).catchall(z.string().max(max))]);
export const channels = z.object({ inbox: z.boolean(), push: z.boolean(), email: z.boolean() });
export const preferencesDto = z.object({
  /** The app's kinds of notification, each with the caller's channels (or the kind's defaults). */
  kinds: z.array(channels.extend({ key: z.string(), label: z.string() })),
  /** Whether the app can email notifications at all. */
  emailAvailable: z.boolean(),
  /** No browser pushes between these times (the inbox still gets everything). */
  quiet: quietHours.nullable(),
});
export type Preferences = z.infer<typeof preferencesDto>;

/** Props of the notification settings: per kind, in the app, this browser's pushes, email; quiet hours. */
export interface NotificationSettingsProps {
  /** The heading; default "What you're notified about". */
  title?: string;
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
  version: 4,
  queries: {
    /** The VAPID public key the browser subscribes with. */
    publicKey: { input: z.object({}), output: z.object({ key: z.string() }), vault: false },
    /** What the caller wants to be notified of, and how. */
    preferences: { input: z.object({ language: z.string().max(5).optional() }), output: preferencesDto, vault: false },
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
        /** Text, or a text per language (`{ en, cs }`) written in each person's (`createPushServer({ languageOf })`). */
        title: text(120),
        body: text(500),
        url: z.string().max(500).optional(),
        tag: z.string().max(60).optional(),
        /** Which of the app's kinds it is (`createPushServer({ kinds })`): each person's preferences for it decide the channels. Default `general`. */
        kind: z.string().max(40).optional(),
        /** False for a browser-only nudge, whatever the preferences. */
        inbox: z.boolean().optional(),
      }),
      output: z.object({ sent: z.number(), removed: z.number(), failed: z.number(), emailed: z.number() }),
      vault: false,
      serverOnly: true,
    },
    /** The caller's channels per kind and quiet hours, in this org. */
    savePreferences: {
      input: z.object({
        kinds: z
          .array(channels.extend({ key: z.string().max(40) }))
          .max(50)
          .optional(),
        quiet: quietHours.nullable().optional(),
      }),
      output: preferencesDto,
      vault: false,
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
    /** Per kind of notification: in the app, browser pushes, email; and quiet hours. For a settings page. */
    NotificationSettings: component<NotificationSettingsProps>(),
  },
  events: {
    /** The caller's inbox changed (read or removed in another tab, or they notified themselves). Others' bells poll. */
    inboxChanged: { payload: z.object({}), live: true, invalidates: ["inbox", "preferences"] },
  },
});
