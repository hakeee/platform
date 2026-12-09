import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { automateCommand, automationDueQuery, automationQuery, defineAutomation } from "@hakeee/module-kit/automation";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rulesContract } from "./contract.js";
import { coversKind, createRulesServer, dueTimes, fill, matches, mentions } from "./server.js";

// A stand-in for the files module, wired up by the app (`triggers`): "attach" emits `attached`.
const docsContract = defineContract({
  id: "docs",
  version: 1,
  commands: { attach: { input: z.object({ id: z.number(), ref: z.string(), name: z.string(), orgId: z.number() }), output: z.object({}), vault: false } },
  events: { attached: z.object({ id: z.number(), ref: z.string(), name: z.string(), orgId: z.number() }) },
});
const docs = defineServerModule({
  contract: docsContract,
  implement: (ctx) => ({ commands: { attach: async (call, p) => (await ctx.emit(call, "attached", p), {}) } }),
});

// A stand-in for an automation source (like tasks): an event trigger, a date trigger and two actions.
const job = z.object({ jobId: z.number(), orgId: z.number(), ownerId: z.number(), title: z.string() });
const jobsContract = defineContract({
  id: "jobs",
  version: 1,
  queries: { automation: automationQuery, automationDue: automationDueQuery },
  commands: {
    finish: { input: job, output: z.object({}), vault: false },
    automate: automateCommand,
  },
  events: { finished: job, changed: { payload: z.object({}), live: true, invalidates: [] } },
});
const dueJobs: Record<string, { jobId: number; ownerId: number; title: string }[]> = {};
const done: { as: number; action: string; params: Record<string, unknown> }[] = [];
const jobs = defineServerModule({
  contract: jobsContract,
  implement: (ctx) => {
    const automation = defineAutomation<{ userId: number; orgId?: number }>({
      triggers: {
        finished: {
          label: { en: "A job is finished", cs: "Práce je hotová" },
          fields: [
            { path: "ownerId", label: "Owner", kind: "person" },
            { path: "title", label: "Title" },
            { path: "siteId", label: "Site", kind: "number", ref: "site" },
          ],
          idFrom: ["jobId"],
        },
        due: {
          label: "A job is due",
          kind: "date",
          fields: [
            { path: "title", label: "Title" },
            { path: "ownerId", label: "Owner", kind: "person" },
          ],
          idFrom: ["jobId"],
          due: (call, dates) => dates.flatMap((date) => (dueJobs[date] ?? []).map((j) => ({ ...j, orgId: call.orgId ?? 0, date }))),
        },
      },
      actions: {
        draft: {
          label: "Draft a message",
          params: [{ key: "about", label: "About", kind: "text", required: true }],
          returns: [{ path: "text", label: "Text" }],
          run: (call, params) => (done.push({ as: call.userId, action: "draft", params }), { text: `Draft about ${String(params.about)}` }),
        },
        notify: {
          label: "Notify",
          params: [
            { key: "people", label: "People", kind: "people", required: true },
            { key: "body", label: "Body", kind: "longText" },
          ],
          run: (call, params) => void done.push({ as: call.userId, action: "notify", params }),
        },
      },
    });
    return {
      queries: { automation: automation.catalog, automationDue: automation.due },
      commands: { finish: async (call, p) => (await ctx.emit(call, "finished", p), {}), automate: automation.automate },
    };
  },
});

const emailed: { as: number; to: string; text: string }[] = [];
const disabled: string[] = [];
let failing = false;
let clock = Date.parse("2026-12-07T06:00:00Z"); // a Monday

function setup() {
  const t = createTestHost([
    docs,
    jobs,
    createRulesServer({
      automation: [jobsContract],
      triggers: {
        "docs.attached": {
          label: "A document is attached",
          contract: docsContract,
          event: "attached",
          fields: [{ path: "ref", label: "Record", kind: "ref" }, "name"],
          eventId: (p: { id: number; ref: string }) => `${p.id}@${p.ref}`,
        },
        lesson: {
          kind: "date",
          label: "A lesson",
          fields: ["client", "room"],
          idFrom: ["lessonId"],
          due: (_call, dates, orgId) => lessons.filter((l) => l.orgId === orgId && dates.includes(l.date)),
        },
      },
      actions: {
        email: {
          label: "Send an email",
          params: ["to", "text"],
          run: (actor, params) => {
            if (failing) throw new Error("mail server down");
            emailed.push({ as: actor.userId, to: String(params.to), text: String(params.text) });
          },
        },
      },
      actorOf: (orgId) => (orgId === 1 ? { userId: 9, sessionId: "automation-1", orgId } : null),
      onDisabled: (rule, _org, error) => void disabled.push(`${rule.name}: ${error}`),
      timeZone: "Europe/Prague",
      tickMs: 0,
      now: () => clock,
    }),
  ]);
  return { ...t, rules: t.host.client(rulesContract), docs: t.host.client(docsContract), jobs: t.host.client(jobsContract) };
}

describe("conditions and placeholders", () => {
  it("evaluates conditions on the payload and fills params", () => {
    const p = { ref: "client:4", name: "Contract.pdf", task: { labels: ["urgent"] }, people: [3, 4], n: 5 };
    expect(
      matches(
        [
          { path: "ref", op: "startsWith", value: "client:" },
          { path: "name", op: "contains", value: "contract" },
        ],
        p,
      ),
    ).toBe(true);
    expect(
      matches(
        [
          { path: "task.labels", op: "contains", value: "urgent" },
          { path: "missing", op: "exists" },
        ],
        p,
      ),
    ).toBe(false);
    expect(matches([{ path: "ref", op: "in", value: ["client:4", "client:5"] }], p)).toBe(true);
    expect(matches([{ path: "people", op: "contains", value: "3" }], p)).toBe(true);
    expect(matches([{ path: "people", op: "contains", value: 5 }], p)).toBe(false);
    // More and less for numbers, after and before for days; a timestamp counts as its day.
    const q = { n: 5, due: "2027-03-01", at: "2027-03-01T22:30:00.000Z", name: "x" };
    expect(matches([{ path: "n", op: "gt", value: 4 }], q)).toBe(true);
    expect(matches([{ path: "n", op: "lt", value: 5 }], q)).toBe(false);
    expect(matches([{ path: "due", op: "gt", value: "2027-02-28" }], q)).toBe(true);
    expect(matches([{ path: "due", op: "lt", value: "2027-03-01" }], q)).toBe(false);
    expect(matches([{ path: "at", op: "eq", value: "2027-03-01" }], q)).toBe(true);
    expect(matches([{ path: "at", op: "lt", value: "2027-03-02" }], q)).toBe(true);
    // Things that don't compare never match either way.
    expect(matches([{ path: "name", op: "gt", value: 1 }], q)).toBe(false);
    expect(matches([{ path: "name", op: "lt", value: "2027-01-01" }], q)).toBe(false);
    expect(matches([{ path: "missing", op: "lt", value: 3 }], q)).toBe(false);
    expect(fill({ text: "New file {name} on {ref}", n: 3, unknown: "{nope}", who: "{people}", count: "{n}", list: "To {people}" }, p)).toEqual({
      text: "New file Contract.pdf on client:4",
      n: 3,
      unknown: "{nope}",
      who: [3, 4],
      count: 5,
      list: "To 3, 4",
    });
  });

  it("tells whether a rule acts on every record of a kind, by its trigger's fields and the conditions on them", () => {
    const any = [
      { path: "item.ref", label: "Record", kind: "ref" as const },
      { path: "item.refType", label: "Kind" },
      { path: "name", label: "Name" },
    ];
    expect(coversKind({ conditions: [] }, any, "client:4")).toBe(true);
    expect(coversKind({ conditions: [{ path: "item.refType", op: "eq", value: "client" }] }, any, "client:4")).toBe(true);
    expect(coversKind({ conditions: [{ path: "item.refType", op: "eq", value: "task" }] }, any, "client:4")).toBe(false);
    expect(coversKind({ conditions: [{ path: "item.ref", op: "startsWith", value: "client:" }] }, any, "client:4")).toBe(true);
    // Conditions on other fields are decided per event, so they don't leave the kind out.
    expect(coversKind({ conditions: [{ path: "name", op: "eq", value: "x" }] }, any, "client:4")).toBe(true);
    const projects = [{ path: "projectId", label: "Project", kind: "number" as const, ref: "project" }];
    expect(coversKind({ conditions: [] }, projects, "project:4")).toBe(true);
    expect(coversKind({ conditions: [] }, projects, "client:4")).toBe(false);
    expect(coversKind({ conditions: [{ path: "projectId", op: "in", value: [3, 5] }] }, projects, "project:4")).toBe(false);
    expect(coversKind({ conditions: [] }, [{ path: "ownerId", label: "Owner", kind: "person" }], "user:4")).toBe(false);
  });

  it("finds the records a rule names, as refs or ids under the type's name", () => {
    const rule = (conditions: Parameters<typeof mentions>[0]["conditions"], params: Record<string, unknown> = {}) => ({
      conditions,
      actions: [{ type: "x", params }],
    });
    expect(mentions(rule([{ path: "ref", op: "eq", value: "client:4" }]), "client:4")).toBe(true);
    expect(mentions(rule([{ path: "ref", op: "in", value: ["client:3", "client:4"] }]), "client:4")).toBe(true);
    expect(mentions(rule([{ path: "ref", op: "neq", value: "client:4" }]), "client:4")).toBe(false);
    expect(mentions(rule([{ path: "task.projectId", op: "eq", value: 4 }]), "project:4")).toBe(true);
    expect(mentions(rule([{ path: "task.projectId", op: "eq", value: 4 }]), "client:4")).toBe(false);
    expect(mentions(rule([], { project: "4", title: "Call" }), "project:4")).toBe(true);
    expect(mentions(rule([], { about: "project:4" }), "project:4")).toBe(true);
    expect(mentions(rule([], { about: "project:41", count: 4 }), "project:4")).toBe(false);
    expect(mentions(rule([], { about: "{ref}" }), "project:4")).toBe(false);
  });

  it("finds when schedules and date rules come due, in the time zone", () => {
    const from = Date.parse("2026-12-06T23:00:00Z"); // Monday 00:00 in Prague
    const to = from + 7 * 86_400_000;
    const weekly = dueTimes({ every: "week", days: [0, 3], time: "08:00" }, "schedule", from, to, "Europe/Prague");
    expect(weekly.map((t) => [t.date, new Date(t.at).toISOString()])).toEqual([
      ["2026-12-07", "2026-12-07T07:00:00.000Z"],
      ["2026-12-10", "2026-12-10T07:00:00.000Z"],
    ]);
    expect(
      dueTimes({ every: "month", days: [1, 31], time: "09:30" }, "schedule", Date.parse("2026-12-01T00:00:00Z"), Date.parse("2027-01-02T00:00:00Z"), "UTC").map(
        (t) => t.date,
      ),
    ).toEqual(["2026-12-01", "2026-12-31", "2027-01-01"]);
    expect(dueTimes({ time: "08:00" }, "date", from, from + 86_400_000, "Europe/Prague").map((t) => t.date)).toEqual(["2026-12-07"]);
  });
});

// The app's own lessons, for a date trigger of the app's.
let lessons: { lessonId: number; orgId: number; date: string; client: string; room: string }[] = [];

describe("rules", () => {
  it("runs matching rules once per event, as the org's service actor", async () => {
    emailed.length = 0;
    const { rules, docs, as } = setup();
    const rule = await rules.commands.save(as(1, 1), {
      name: "Tell the client about new documents",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "startsWith", value: "client:" }],
      actions: [{ type: "email", params: { to: "{ref}", text: "New document: {name}" } }],
    });
    await docs.commands.attach(as(2, 1), { id: 1, ref: "client:4", name: "Contract.pdf", orgId: 1 });
    await docs.commands.attach(as(2, 1), { id: 1, ref: "client:4", name: "Contract.pdf", orgId: 1 }); // delivered twice
    await docs.commands.attach(as(2, 1), { id: 2, ref: "task:7", name: "Plan.pdf", orgId: 1 }); // no match
    await docs.commands.attach(as(2, 2), { id: 3, ref: "client:5", name: "Other org.pdf", orgId: 2 }); // no rule there
    expect(emailed).toEqual([{ as: 9, to: "client:4", text: "New document: Contract.pdf" }]);
    expect((await rules.queries.runs(as(1, 1), { ruleId: rule.id })).map((r) => r.status)).toEqual(["skipped", "ok"]);
    expect((await rules.queries.list(as(1, 1), {}))[0]!.recent).toEqual(["skipped", "ok"]);
    await expect(rules.queries.runs(as(1, 2), { ruleId: rule.id })).rejects.toThrow(/no such rule/);
  });

  it("switches a rule off after repeated failures and tells someone", async () => {
    emailed.length = 0;
    disabled.length = 0;
    const { rules, docs, as } = setup();
    const rule = await rules.commands.save(as(1, 1), {
      name: "Fragile",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    failing = true;
    for (let i = 10; i < 14; i++) await docs.commands.attach(as(2, 1), { id: i, ref: "task:1", name: "f", orgId: 1 });
    failing = false;
    const [saved] = await rules.queries.list(as(1, 1), {});
    expect(saved).toMatchObject({ enabled: false, failures: 3 });
    expect(disabled).toEqual(["Fragile: mail server down"]);
    expect((await rules.queries.runs(as(1, 1), { ruleId: rule.id })).length).toBe(3);
    await rules.commands.setEnabled(as(1, 1), { id: rule.id, enabled: true });
    await docs.commands.attach(as(2, 1), { id: 20, ref: "task:1", name: "f", orgId: 1 });
    expect(emailed).toHaveLength(1);
  });

  it("offers the modules' triggers and actions beside the app's, in the caller's language", async () => {
    const { rules, as } = setup();
    const catalog = await rules.queries.catalog(as(1, 1), { language: "cs" });
    expect(catalog.triggers.map((t) => [t.key, t.label, t.kind, t.source])).toEqual([
      ["rules.schedule", "Podle plánu", "schedule", "rules"],
      ["docs.attached", "A document is attached", "event", "app"],
      ["lesson", "A lesson", "date", "app"],
      ["jobs.finished", "Práce je hotová", "event", "jobs"],
      ["jobs.due", "A job is due", "date", "jobs"],
    ]);
    expect(catalog.actions.map((a) => a.key)).toEqual(["jobs.draft", "jobs.notify", "email"]);
    expect(catalog.actions[2]!.params).toEqual([
      { key: "to", label: "to", kind: "text" },
      { key: "text", label: "text", kind: "text" },
    ]);
  });

  it("lists the rules that name a record, in the caller's org", async () => {
    const { rules, as } = setup();
    const save = (org: number, name: string, ref: string) =>
      rules.commands.save(as(1, org), {
        name,
        trigger: "docs.attached",
        conditions: [{ path: "ref", op: "eq", value: ref }],
        actions: [{ type: "email", params: { to: "a@b.c", text: "{name}" } }],
      });
    await save(1, "Client 4", "client:4");
    await save(1, "Client 5", "client:5");
    await save(2, "Other org", "client:4");
    expect((await rules.queries.about(as(1, 1), { ref: "client:4" })).map((r) => [r.name, r.match])).toEqual([["Client 4", "record"]]);
    await expect(rules.queries.about(as(1, 1), { ref: "nonsense" })).rejects.toThrow();
  });

  it("lists the rules acting on every record of a kind after those naming it", async () => {
    const { rules, as } = setup();
    const email = [{ type: "email", params: { to: "a@b.c", text: "{name}" } }];
    const plain = [{ type: "email", params: { to: "a@b.c", text: "done" } }];
    await rules.commands.save(as(1, 1), { name: "Any document", trigger: "docs.attached", conditions: [], actions: email });
    await rules.commands.save(as(1, 1), {
      name: "Contracts",
      trigger: "docs.attached",
      conditions: [{ path: "name", op: "contains", value: "contract" }],
      actions: email,
    });
    await rules.commands.save(as(1, 1), {
      name: "Clients 4 and 6",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "in", value: ["client:4", "client:6"] }],
      actions: email,
    });
    await rules.commands.save(as(1, 1), {
      name: "Not 4",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "neq", value: "client:4" }],
      actions: email,
    });
    // Jobs hold a site by its id: rules on jobs.finished act on every site, unless a condition picks another.
    await rules.commands.save(as(1, 1), { name: "Every finished job", trigger: "jobs.finished", conditions: [], actions: plain });
    await rules.commands.save(as(1, 1), { name: "Site 2", trigger: "jobs.finished", conditions: [{ path: "siteId", op: "eq", value: 2 }], actions: plain });
    await rules.commands.save(as(1, 1), { name: "Schedule", trigger: "rules.schedule", timing: { every: "day" }, conditions: [], actions: plain });

    const about = async (ref: string) => (await rules.queries.about(as(1, 1), { ref })).map((r) => `${r.name}: ${r.match}`);
    expect(await about("client:4")).toEqual(["Any document: kind", "Contracts: kind", "Clients 4 and 6: record"]);
    expect(await about("client:5")).toEqual(["Any document: kind", "Contracts: kind", "Not 4: kind"]);
    // A document can be attached to any record, so those rules are about sites too.
    const anyRecord = ["Any document: kind", "Contracts: kind", "Not 4: kind"];
    expect(await about("site:1")).toEqual([...anyRecord, "Every finished job: kind"]);
    expect(await about("site:2")).toEqual([...anyRecord, "Every finished job: kind", "Site 2: record"]);
  });

  it("refuses unknown triggers and actions, and schedules without a time plan", async () => {
    const { rules, as } = setup();
    await expect(rules.commands.save(as(1, 1), { name: "x", trigger: "nope", conditions: [], actions: [{ type: "email", params: {} }] })).rejects.toThrow(
      /unknown trigger/,
    );
    await expect(
      rules.commands.save(as(1, 1), { name: "x", trigger: "docs.attached", conditions: [], actions: [{ type: "sms", params: {} }] }),
    ).rejects.toThrow(/unknown action/);
    await expect(
      rules.commands.save(as(1, 1), { name: "x", trigger: "rules.schedule", conditions: [], actions: [{ type: "email", params: {} }] }),
    ).rejects.toThrow(/needs `every`/);
    await expect(
      rules.commands.save(as(1, 1), {
        name: "x",
        trigger: "rules.schedule",
        timing: { every: "week" },
        conditions: [],
        actions: [{ type: "email", params: {} }],
      }),
    ).rejects.toThrow(/days 0–6/);
    // Values the event and earlier actions don't provide.
    await expect(
      rules.commands.save(as(1, 1), { name: "x", trigger: "docs.attached", conditions: [], actions: [{ type: "email", params: { to: "a", text: "{nope}" } }] }),
    ).rejects.toThrow(/action 1 uses \{nope\}/);
    await expect(
      rules.commands.save(as(1, 1), {
        name: "x",
        trigger: "jobs.finished",
        conditions: [],
        actions: [{ type: "jobs.notify", params: { people: "{last.text}" } }],
      }),
    ).rejects.toThrow(/\{last\.text\}/);
    await rules.commands.save(as(1, 1), {
      name: "chained",
      trigger: "jobs.finished",
      conditions: [],
      actions: [
        { type: "jobs.draft", params: { about: "{title} at {at}" } },
        { type: "email", params: { to: "{ownerId}", text: "{last.text} / {steps.0.text}" } },
      ],
    });
    const dated = await rules.commands.save(as(1, 1), { name: "x", trigger: "jobs.due", conditions: [], actions: [{ type: "email", params: {} }] });
    expect(dated.timing).toEqual({ offsetDays: 0, time: "08:00" });
  });

  it("runs a module's actions on its events, each action's result there for the next", async () => {
    done.length = 0;
    const { rules, jobs, as } = setup();
    await rules.commands.save(as(1, 1), {
      name: "Tell the owner",
      trigger: "jobs.finished",
      conditions: [],
      actions: [
        { type: "jobs.draft", params: { about: "{title}" } },
        { type: "jobs.notify", params: { people: "{ownerId}", body: "{last.text}" } },
      ],
    });
    const finished = { jobId: 5, orgId: 1, ownerId: 3, title: "Hall booking" };
    await jobs.commands.finish(as(2, 1), finished);
    await jobs.commands.finish(as(2, 1), finished); // the same job again: once
    expect(done).toEqual([
      { as: 9, action: "draft", params: { about: "Hall booking" } },
      { as: 9, action: "notify", params: { people: [3], body: "Draft about Hall booking" } },
    ]);
  });

  it("records a module's refusal of a param as a failed run", async () => {
    done.length = 0;
    const { rules, jobs, as } = setup();
    const rule = await rules.commands.save(as(1, 1), {
      name: "Broken",
      trigger: "jobs.finished",
      conditions: [],
      actions: [{ type: "jobs.notify", params: { people: "nobody" } }],
    });
    await jobs.commands.finish(as(2, 1), { jobId: 6, orgId: 1, ownerId: 3, title: "x" });
    const [run] = await rules.queries.runs(as(1, 1), { ruleId: rule.id });
    expect(run).toMatchObject({ status: "failed", error: expect.stringMatching(/not a valid people/) });
    expect(done).toEqual([]);
  });

  it("runs schedules when they come due, once, and lists what's coming", async () => {
    emailed.length = 0;
    clock = Date.parse("2026-12-07T06:00:00Z"); // Monday 07:00 in Prague
    const { rules, as } = setup();
    const rule = await rules.commands.save(as(1, 1), {
      name: "Monday digest",
      trigger: "rules.schedule",
      timing: { every: "week", days: [0], time: "08:00" },
      conditions: [],
      actions: [{ type: "email", params: { to: "team", text: "Week of {date}" } }],
    });
    expect(await rules.queries.upcoming(as(1, 1), { days: 14 })).toEqual([
      { ruleId: rule.id, at: "2026-12-07T07:00:00.000Z" },
      { ruleId: rule.id, at: "2026-12-14T07:00:00.000Z" },
    ]);
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(0);
    clock = Date.parse("2026-12-07T07:01:00Z");
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(1);
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(0);
    expect(emailed).toEqual([{ as: 9, to: "team", text: "Week of 2026-12-07" }]);
  });

  it("runs date rules for each record due, offset from its date", async () => {
    done.length = 0;
    clock = Date.parse("2026-12-07T06:00:00Z");
    const { rules, as } = setup();
    dueJobs["2026-12-07"] = [{ jobId: 1, ownerId: 3, title: "Due today" }];
    dueJobs["2026-12-05"] = [
      { jobId: 2, ownerId: 4, title: "Two days late" },
      { jobId: 3, ownerId: 5, title: "Also late" },
    ];
    const rule = await rules.commands.save(as(1, 1), {
      name: "Overdue reminder",
      trigger: "jobs.due",
      timing: { offsetDays: 2, time: "08:00" },
      conditions: [{ path: "ownerId", op: "neq", value: 5 }],
      actions: [{ type: "jobs.notify", params: { people: "{ownerId}", body: "{title} is overdue" } }],
    });
    expect(await rules.queries.upcoming(as(1, 1), { days: 1 })).toEqual([{ ruleId: rule.id, at: "2026-12-07T07:00:00.000Z", count: 1 }]);
    clock = Date.parse("2026-12-07T08:00:00Z");
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(1); // the other is skipped by the condition
    expect(done).toEqual([{ as: 9, action: "notify", params: { people: [4], body: "Two days late is overdue" } }]);
  });

  it("runs date rules on the app's own records, before their date", async () => {
    clock = Date.parse("2026-12-07T06:00:00Z");
    const { rules, as } = setup();
    emailed.length = 0;
    lessons = [
      { lessonId: 1, orgId: 1, date: "2026-12-09", client: "Anna", room: "Hall" },
      { lessonId: 2, orgId: 2, date: "2026-12-09", client: "Other org", room: "Hall" },
      { lessonId: 3, orgId: 1, date: "2026-12-10", client: "Too late", room: "Hall" },
    ];
    const rule = await rules.commands.save(as(1, 1), {
      name: "Lesson reminder",
      trigger: "lesson",
      timing: { offsetDays: -2, time: "18:00" },
      conditions: [],
      actions: [{ type: "email", params: { to: "{client}", text: "See you on {date} in the {room}" } }],
    });
    expect(await rules.queries.upcoming(as(1, 1), { days: 1 })).toEqual([{ ruleId: rule.id, at: "2026-12-07T17:00:00.000Z", count: 1 }]);
    clock = Date.parse("2026-12-07T17:30:00Z");
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(1);
    expect((await rules.commands.tick(as(1, 1), {})).fired).toBe(0);
    expect(emailed).toEqual([{ as: 9, to: "Anna", text: "See you on 2026-12-09 in the Hall" }]);
  });
});
