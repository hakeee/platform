import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";

export const feedDto = z.object({
  id: z.number(),
  kind: z.string(),
  /** What the kind needs to know (a course id, a room); empty for "mine". */
  param: z.string(),
  label: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type Feed = z.infer<typeof feedDto>;

/** Props of the feeds panel a record's page shows, e.g. "subscribe to this course". */
export interface CalendarFeedsProps {
  /** Only feeds of this kind; the panel offers to create one. */
  kind: string;
  /** What the kind needs (the course id), for kinds with `needsParam`. */
  param?: string;
  /** The heading; default "Calendar subscription". */
  title?: string;
}

/**
 * Calendar subscriptions (ICS) behind secret links: Google, Apple and Outlook
 * fetch `<public prefix>/calendar/<token>.ics` without a login. The app
 * registers the kinds of feed and what each contains; the feed is computed as
 * its owner, through IAM, so it never shows more than they may see. Only a
 * hash of the token is stored; the link is shown once.
 */
export const calendarContract = defineContract({
  id: "calendar",
  version: 1,
  queries: {
    mine: { input: z.object({}), output: z.array(feedDto), vault: false },
    kinds: { input: z.object({}), output: z.array(z.object({ kind: z.string(), label: z.string(), needsParam: z.boolean() })), vault: false },
  },
  commands: {
    /** A new feed; `path` (with the secret token) is returned this once. */
    create: {
      input: z.object({ kind: z.string().max(40), param: z.string().max(100).optional() }),
      output: z.object({ feed: feedDto, path: z.string() }),
      vault: false,
    },
    revoke: { input: z.object({ id: z.number() }), output: z.object({ revoked: z.boolean() }), vault: false },
  },
  pages: {
    /** The caller's subscriptions: create one of the kinds without a choice, see when each was last fetched, revoke. Needs `createWebHost({ publicUrl })`. */
    feeds: { path: "/calendar/subscriptions", params: z.object({}) },
  },
  components: {
    /** One kind's subscriptions, for a record's page. */
    CalendarFeeds: component<CalendarFeedsProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["mine"] },
  },
});
