import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A record another module owns, `type:id` (`task:12`, `client:4`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);

export const entryDto = z.object({
  id: z.number(),
  userId: z.number(),
  date: z.string(),
  minutes: z.number(),
  about: z.string().nullable(),
  note: z.string(),
  billable: z.boolean(),
  createdAt: z.string(),
});
export type Entry = z.infer<typeof entryDto>;

export const timerDto = z.object({ startedAt: z.number(), about: z.string().nullable(), note: z.string(), billable: z.boolean() });
export type Timer = z.infer<typeof timerDto>;

export const reportRow = z.object({ key: z.string(), minutes: z.number(), billable: z.number(), entries: z.number() });

/** Props of the time spent on a record, on its page. */
export interface RecordTimeProps {
  /** The record, `type:id`: its entries and total; new ones (and the timer) are on it. */
  about: string;
  /** Heading; default "Time". */
  title?: string;
}

const entryFields = {
  date: isoDate,
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  about: ref.nullable().optional(),
  note: z.string().max(500).optional(),
  billable: z.boolean().optional(),
};

/**
 * Time tracking: people log minutes on a day, optionally on a record of
 * another module (the app's access rule for its type decides who may), or
 * run a timer and stop it into an entry. People see and change their own
 * time; `time:manageAll` sees and changes everyone's, and gets the team's
 * reports.
 */
export const timeContract = defineContract({
  id: "time",
  version: 1,
  actions: ["manageAll"],
  queries: {
    /** Entries between two dates (at most 366 days): the caller's, someone's (manageAll), or everyone's on a record. */
    entries: {
      input: z.object({ from: isoDate, to: isoDate, userId: z.number().optional(), about: ref.optional() }),
      output: z.array(entryDto),
      vault: false,
    },
    /** Totals between two dates, by person, record or day; the caller's own unless they may see everyone's. */
    report: {
      input: z.object({ from: isoDate, to: isoDate, by: z.enum(["person", "about", "day"]), about: ref.optional() }),
      output: z.array(reportRow),
      vault: false,
    },
    /** The same entries as a CSV file (for a spreadsheet or payroll). */
    csv: {
      input: z.object({ from: isoDate, to: isoDate, about: ref.optional() }),
      output: z.object({ filename: z.string(), text: z.string() }),
      vault: false,
    },
    /** The caller's running timer, if any. */
    timer: { input: z.object({}), output: timerDto.nullable(), vault: false },
    /** For dashboards: hours logged and billable hours (the caller's, or everyone's with manageAll). */
    metrics: metricsQuery,
    measure: measureQuery,
    /** For AI conversations: the time spent on a record. */
    context: contextQuery,
    automation: automationQuery,
  },
  commands: {
    /** Logs time: the caller's own, or someone else's with manageAll (`userId`). */
    log: { input: z.object({ ...entryFields, userId: z.number().optional() }), output: entryDto, vault: false },
    update: {
      input: z.object({ id: z.number(), ...entryFields, date: isoDate.optional(), minutes: entryFields.minutes.optional() }),
      output: entryDto,
      vault: false,
    },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
    /** Starts the caller's timer (one at a time: a running one is stopped into an entry first). */
    start: {
      input: z.object({ about: ref.nullable().optional(), note: z.string().max(500).optional(), billable: z.boolean().optional() }),
      output: timerDto,
      vault: false,
    },
    /** Stops the timer into an entry (at least a minute; nothing under 30 seconds). */
    stop: { input: z.object({}), output: entryDto.nullable(), vault: false },
    automate: automateCommand,
  },
  pages: {
    /** The caller's week, the timer, and (with manageAll) the team's totals. */
    week: { path: "/time", params: z.object({}) },
  },
  components: {
    /** Time on a record: total, entries, logging and the timer. */
    RecordTime: component<RecordTimeProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["entries", "report", "timer", "csv"] },
    /** Time was logged (also by stopping the timer). */
    logged: z.object({
      orgId: z.number(),
      entryId: z.number(),
      userId: z.number(),
      date: z.string(),
      minutes: z.number(),
      about: z.string().nullable(),
      note: z.string(),
      billable: z.boolean(),
      at: z.number(),
    }),
  },
});
