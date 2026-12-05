import { defineContract } from "@hakeee/module-host";
import { z } from "zod";

export const condition = z.object({
  /** A dotted path into the event payload, e.g. `ref` or `task.labels`. */
  path: z
    .string()
    .regex(/^[A-Za-z_][\w.]*$/)
    .max(80),
  op: z.enum(["eq", "neq", "in", "contains", "startsWith", "exists"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional(),
});
export type Condition = z.infer<typeof condition>;

export const action = z.object({
  /** One of the app's registered actions. */
  type: z.string().max(60),
  /** The action's settings; `{payload.path}` placeholders in strings are filled from the event. */
  params: z.record(z.string(), z.unknown()),
});
export type RuleAction = z.infer<typeof action>;

export const ruleDto = z.object({
  id: z.number(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: z.string(),
  conditions: z.array(condition),
  actions: z.array(action),
  /** Failures in a row; the rule switches itself off at the limit. */
  failures: z.number(),
  createdBy: z.number().nullable(),
  updatedAt: z.string(),
});
export type Rule = z.infer<typeof ruleDto>;

export const runDto = z.object({
  id: z.number(),
  ruleId: z.number(),
  eventId: z.string(),
  status: z.enum(["ok", "failed", "skipped"]),
  error: z.string().nullable(),
  createdAt: z.string(),
});

const ruleInput = {
  name: z.string().trim().min(1).max(120),
  trigger: z.string().max(60),
  conditions: z.array(condition).max(20),
  actions: z.array(action).min(1).max(10),
};

/**
 * Automation: "when a file is attached to a client, email the client". The app
 * registers the triggers (module events) and the actions; admins combine them
 * into rules. Rules run as the org's service actor, not as whoever caused the
 * event, run once per event, keep a log, and switch themselves off after
 * repeated failures.
 */
export const rulesContract = defineContract({
  id: "rules",
  version: 1,
  queries: {
    catalog: {
      input: z.object({}),
      output: z.object({
        triggers: z.array(z.object({ key: z.string(), label: z.string(), fields: z.array(z.string()) })),
        actions: z.array(z.object({ key: z.string(), label: z.string(), params: z.array(z.string()) })),
      }),
      vault: false,
    },
    list: { input: z.object({}), output: z.array(ruleDto), vault: false },
    runs: { input: z.object({ ruleId: z.number(), limit: z.number().int().min(1).max(500).optional() }), output: z.array(runDto), vault: false },
  },
  commands: {
    save: { input: z.object({ id: z.number().optional(), ...ruleInput }), output: ruleDto, vault: false },
    setEnabled: { input: z.object({ id: z.number(), enabled: z.boolean() }), output: ruleDto, vault: false },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
  },
  pages: {
    /** The org's rules: write them from the app's triggers and actions, switch them on and off, see their runs. From `@hakeee/module-rules/web`. */
    rules: { path: "/rules", params: z.object({}) },
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list", "runs"] },
  },
});
