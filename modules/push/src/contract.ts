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

/**
 * Web Push: browsers subscribe on their push service (FCM, Mozilla, Apple,
 * Windows) and the server notifies users there. Endpoints must be one of those
 * services over HTTPS, so a subscription can't make the server call anywhere.
 * What to notify about (reminders, new messages) is the app's or another
 * module's business, through `notify`.
 */
export const pushContract = defineContract({
  id: "push",
  version: 2,
  queries: {
    /** The VAPID public key the browser subscribes with. */
    publicKey: { input: z.object({}), output: z.object({ key: z.string() }), vault: false },
    /** How many browsers the caller has subscribed. */
    mine: { input: z.object({}), output: z.object({ devices: z.number() }), vault: false },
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
      }),
      output: z.object({ sent: z.number(), removed: z.number(), failed: z.number() }),
      vault: false,
      serverOnly: true,
    },
    /** Rules' actions: notify people's browsers. */
    automate: automateCommand,
  },
  components: {
    /**
     * Turns notifications on or off in this browser. The app's service worker
     * shows them: `handlePush(self)` from `@hakeee/module-push/sw`.
     */
    PushToggle: component<PushToggleProps>(),
  },
});
