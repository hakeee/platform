import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationDueQuery, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { portalQuery } from "@hakeee/module-kit/portal";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** A record another module owns, `type:id` (`client:4`, `course:12`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);

/** When a resource can be booked: the same hours on the listed weekdays (0 = Monday … 6 = Sunday). */
export const openHours = z
  .object({ from: clock, to: clock, days: z.array(z.number().int().min(0).max(6)).min(1).max(7) })
  .refine((o) => o.from < o.to, { message: "opening hours end before they start" });
export type OpenHours = z.infer<typeof openHours>;
export const ALWAYS_OPEN: OpenHours = { from: "00:00", to: "23:59", days: [0, 1, 2, 3, 4, 5, 6] };

export const resourceDto = z.object({
  id: z.number(),
  name: z.string(),
  /** What kind of thing it is, the app's words: "room", "equipment", "vehicle". */
  kind: z.string(),
  description: z.string(),
  /** How many bookings may overlap (4 agility sets, a hall for one group). */
  capacity: z.number(),
  open: openHours,
  /** A swatch name for the calendar (`teal`), or null for the default. */
  color: z.string().nullable(),
  archived: z.boolean(),
});
export type Resource = z.infer<typeof resourceDto>;

export const bookingStatus = z.enum(["confirmed", "waitlisted", "cancelled"]);
export type BookingStatus = z.infer<typeof bookingStatus>;

export const bookingDto = z.object({
  id: z.number(),
  resourceId: z.number(),
  /** Bookings made together as a weekly repeat share one; null for a single booking. */
  seriesId: z.number().nullable(),
  /** The day and wall-clock start in the org's time zone. */
  date: z.string(),
  time: z.string(),
  durationMinutes: z.number(),
  /** UTC instants (ms) of the start and end, for "upcoming" and calendars. */
  startsAt: z.number(),
  endsAt: z.number(),
  title: z.string(),
  notes: z.string(),
  /** The record it's for (`client:4`, `course:12`), if any. */
  about: z.string().nullable(),
  /** People on it (trainers, staff), for clashes and "my bookings". */
  people: z.array(z.number()),
  status: bookingStatus,
  bookedBy: z.number().nullable(),
  createdAt: z.string(),
});
export type Booking = z.infer<typeof bookingDto>;

/** A person on two overlapping bookings (on different resources, or the same one with room to spare). */
export const clashDto = z.object({ bookingId: z.number(), withId: z.number(), personId: z.number() });

export const skipReason = z.enum(["full", "closed", "past"]);
export type SkipReason = z.infer<typeof skipReason>;

/** Props of the bookings shown on another module's record page. */
export interface RecordBookingsProps {
  /** The record, `type:id` (`client:4`): its upcoming bookings, and new ones are made about it. */
  about: string;
  /** Title for new bookings made here; default none (the person types one). */
  defaultTitle?: string;
  /** Heading; default "Bookings". */
  title?: string;
}

/** Props of the caller's upcoming bookings, for a home page. */
export interface MyBookingsProps {
  /** At most this many, soonest first. Default 5. */
  limit?: number;
}

const bookingInput = {
  resourceId: z.number(),
  date: isoDate,
  time: clock,
  durationMinutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60),
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(5000).optional(),
  about: ref.nullable().optional(),
  people: z.array(z.number()).max(20).optional(),
};

/** What booking events say, for rules' conditions and placeholders. */
export const bookingFacts = z.object({
  orgId: z.number(),
  bookingId: z.number(),
  /** `booking:<id>`. */
  ref: z.string(),
  resourceId: z.number(),
  resource: z.string(),
  date: z.string(),
  time: z.string(),
  durationMinutes: z.number(),
  title: z.string(),
  about: z.string().nullable(),
  people: z.array(z.number()),
  status: bookingStatus,
  bookedBy: z.number().nullable(),
  at: z.number(),
});
export type BookingFacts = z.infer<typeof bookingFacts>;

/**
 * Rooms, halls and equipment, and bookings of them. A resource takes as many
 * overlapping bookings as its capacity, within its opening hours; a booking
 * that doesn't fit is refused, or put on the waitlist and confirmed by itself
 * when a place frees up. Bookings can repeat weekly, say which record they're
 * for (`client:4`, the app's own records, checked by the app's `access` rule
 * for that type), and name the people on them, whose double bookings show as
 * clashes. People change bookings they made or are on; `bookings:manageAll`
 * changes any, `bookings:manageResources` the resources.
 */
export const bookingsContract = defineContract({
  id: "bookings",
  version: 1,
  actions: ["manageResources", "manageAll"],
  queries: {
    resources: { input: z.object({ includeArchived: z.boolean().optional() }), output: z.array(resourceDto), vault: false },
    /** Bookings between two dates (inclusive, at most 62 days), cancelled ones left out unless asked; with people's clashes. */
    schedule: {
      input: z.object({ from: isoDate, to: isoDate, resourceIds: z.array(z.number()).max(100).optional(), includeCancelled: z.boolean().optional() }),
      output: z.object({ bookings: z.array(bookingDto), clashes: z.array(clashDto) }),
      vault: false,
    },
    /** Start times where something `durationMinutes` long still fits on a resource, per day (at most 14 days). */
    free: {
      input: z.object({
        resourceId: z.number(),
        from: isoDate,
        to: isoDate,
        durationMinutes: z
          .number()
          .int()
          .min(5)
          .max(24 * 60),
        stepMinutes: z.number().int().min(5).max(240).optional(),
      }),
      output: z.array(z.object({ date: z.string(), times: z.array(z.string()) })),
      vault: false,
    },
    /** Upcoming bookings the caller made or is on, soonest first. */
    mine: { input: z.object({ limit: z.number().int().min(1).max(100).optional() }), output: z.array(bookingDto), vault: false },
    /** Upcoming (and, with `past`, earlier) bookings about one record. */
    about: { input: z.object({ about: ref, past: z.boolean().optional() }), output: z.array(bookingDto), vault: false },
    /** Resources and bookings by name, for pickers elsewhere and their labels. */
    lookup: lookupQuery,
    /** For AI conversations: a resource's coming bookings, a booking, or the bookings about any record (`client:4`). */
    context: contextQuery,
    /** For the client portal: their upcoming bookings (about `subject`). */
    portal: portalQuery,
    /** For rules: bookings made, cancelled, confirmed from the waitlist, and a booking's day; booking as an action. */
    /** For dashboards: bookings and booked hours by day; the waitlist from today. */
    metrics: metricsQuery,
    measure: measureQuery,
    automation: automationQuery,
    automationDue: automationDueQuery,
  },
  commands: {
    saveResource: {
      input: z.object({
        id: z.number().optional(),
        name: z.string().trim().min(1).max(100),
        kind: z.string().trim().max(40).optional(),
        description: z.string().max(2000).optional(),
        capacity: z.number().int().min(1).max(1000).optional(),
        open: openHours.optional(),
        color: z.string().max(30).nullable().optional(),
        archived: z.boolean().optional(),
      }),
      output: resourceDto,
      vault: false,
    },
    /**
     * Books a resource, once or every `repeat.everyWeeks` weeks until `repeat.until`. Occurrences that
     * don't fit are skipped with the reason, or with `waitlist` put on the waitlist when it's only full.
     */
    book: {
      input: z.object({
        ...bookingInput,
        repeat: z.object({ everyWeeks: z.number().int().min(1).max(4), until: isoDate }).optional(),
        waitlist: z.boolean().optional(),
      }),
      output: z.object({ bookings: z.array(bookingDto), skipped: z.array(z.object({ date: z.string(), reason: skipReason })) }),
      vault: false,
    },
    /** Moves or edits one booking; a new time must fit (409 otherwise). */
    update: {
      input: z.object({
        id: z.number(),
        resourceId: z.number().optional(),
        date: isoDate.optional(),
        time: clock.optional(),
        durationMinutes: bookingInput.durationMinutes.optional(),
        title: bookingInput.title.optional(),
        notes: bookingInput.notes,
        about: bookingInput.about,
        people: bookingInput.people,
      }),
      output: bookingDto,
      vault: false,
    },
    /** Cancels a booking, or it and the later ones of its series. Waitlisted bookings that now fit are confirmed. */
    cancel: {
      input: z.object({ id: z.number(), following: z.boolean().optional() }),
      output: z.object({ cancelled: z.number(), confirmed: z.array(z.number()) }),
      vault: false,
    },
    /** Rules' actions: book a resource, cancel a booking. */
    automate: automateCommand,
  },
  pages: {
    /** The week by resource: book by clicking a free spot, open a booking to move or cancel it. */
    calendar: { path: "/bookings", params: z.object({}) },
    /** Resources: add, edit capacity and opening hours, archive. Needs `bookings:manageResources` to change them. */
    resources: { path: "/bookings/resources", params: z.object({}) },
  },
  components: {
    /** Upcoming bookings about a record, with a button to book one for it. */
    RecordBookings: component<RecordBookingsProps>(),
    /** The caller's upcoming bookings. */
    MyBookings: component<MyBookingsProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["resources", "schedule", "free", "mine", "about"] },
    /** Bookings were made (confirmed or waitlisted): one event per `book`, about its first booking, with how many it made. */
    booked: bookingFacts.extend({ occurrences: z.number() }),
    /** A booking was cancelled. */
    cancelled: bookingFacts.extend({ by: z.number() }),
    /** A waitlisted booking was confirmed because a place freed up. */
    confirmed: bookingFacts,
  },
});
