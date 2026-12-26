import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";

/** Something the app has events of ("sessions"), narrowed by what's picked per field: any of a field's values, and every field. */
export const partDto = z.object({
  source: z.string().min(1).max(40),
  /** Values per field (`{ who: ["me"], course: ["3", "4"] }`). A field left out or empty is everything. */
  picks: z.record(z.string().max(40), z.array(z.string().min(1).max(100)).max(100)),
  /** What each event says besides its title and time, of the source's `details`. Left out: the source's own choice. */
  details: z.array(z.string().min(1).max(40)).max(30).optional(),
});
export type FeedPart = z.infer<typeof partDto>;

export const feedDto = z.object({
  id: z.number(),
  name: z.string(),
  parts: z.array(partDto),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type Feed = z.infer<typeof feedDto>;

export const sourceDto = z.object({
  source: z.string(),
  label: z.string(),
  fields: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      /** What nothing picked means ("Everyone"). */
      all: z.string(),
      /** `archived`: not offered any more, but links that have it keep it. */
      choices: z.array(z.object({ value: z.string(), label: z.string(), archived: z.boolean() })),
      /** Picked when someone starts a new link. */
      initial: z.array(z.string()),
    }),
  ),
  /** What its events can also say ("Trainer", "Notes"); `initial`: they do unless someone switches it off. */
  details: z.array(z.object({ key: z.string(), label: z.string(), initial: z.boolean() })),
});
export type FeedSource = z.infer<typeof sourceDto>;

const name = z.string().trim().min(1).max(100);
const parts = z.array(partDto).min(1).max(10);

/** Props of the panel a record's page shows, e.g. "subscribe to this course". */
export interface CalendarFeedsProps {
  /** What a new link is called. */
  name: string;
  /** What a new link has in it. The panel lists the caller's links that have all of one of these parts' picks. */
  parts: readonly FeedPart[];
  /** The heading; default "Calendar subscription". */
  title?: string;
}

/**
 * Calendar subscriptions (ICS) behind secret links: Google, Apple and Outlook
 * fetch `<public prefix>/calendar/<token>.ics` without a login. The app
 * registers the sources of events and what they can be narrowed by; each
 * person arranges as many links as they like, each with one or more parts
 * (the same event is in it once). A link is computed as its owner, through IAM, so it never shows more than they
 * may see. Only a hash of the token is stored; the link is shown once, and
 * what's in it can change without subscribing again.
 */
export const calendarContract = defineContract({
  id: "calendar",
  version: 2,
  queries: {
    mine: { input: z.object({}), output: z.array(feedDto), vault: false },
    /** What links can be made of, as the caller. */
    sources: { input: z.object({ language: z.string().max(10).optional() }), output: z.array(sourceDto), vault: false },
    /** What a link with these parts would have in it: how many events, and the next few as they'd read. */
    preview: {
      input: z.object({ parts }),
      output: z.object({
        count: z.number(),
        next: z.array(
          z.object({ date: z.string(), time: z.string().nullable(), summary: z.string(), description: z.string().nullable(), url: z.string().nullable() }),
        ),
      }),
      vault: false,
    },
  },
  commands: {
    /** A new link; `path` (with the secret token) is returned this once. */
    create: { input: z.object({ name, parts }), output: z.object({ feed: feedDto, path: z.string() }), vault: false },
    /** Renames a link or changes what's in it. Calendar apps follow at their next fetch. */
    update: { input: z.object({ id: z.number(), name: name.optional(), parts: parts.optional() }), output: feedDto, vault: false },
    /** A new address for the same link (lost, or leaked): the old one stops. */
    renew: { input: z.object({ id: z.number() }), output: z.object({ feed: feedDto, path: z.string() }), vault: false },
    revoke: { input: z.object({ id: z.number() }), output: z.object({ revoked: z.boolean() }), vault: false },
  },
  pages: {
    /** The caller's links (`CalendarLinks`). Needs `createWebHost({ publicUrl })`. */
    feeds: { path: "/calendar/subscriptions", params: z.object({}) },
  },
  components: {
    /** All of the caller's links: arrange new ones, change what's in them, stop them. */
    CalendarLinks: component<{ title?: string }>(),
    /** The links with a record in them, for its page, and a button for one. */
    CalendarFeeds: component<CalendarFeedsProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["mine"] },
  },
});
