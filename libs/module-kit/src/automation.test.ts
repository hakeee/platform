import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AutomationParamError, checkTriggers, coerceParam, defineAutomation } from "./automation.js";

type Call = { userId: number; orgId: number };

describe("automation sources", () => {
  const ran: unknown[] = [];
  const automation = defineAutomation<Call>({
    triggers: {
      completed: {
        label: { en: "A task is completed", cs: "Úkol je hotový" },
        fields: [
          { path: "assigneeId", label: "Assignee", kind: "person" },
          { path: "priority", label: "Priority", choices: [{ value: "high", label: { en: "High", cs: "Vysoká" } }] },
          { path: "projectId", label: "Project", kind: "choice", choices: (call) => [{ value: String(call.orgId * 10), label: "Seminars" }] },
        ],
        idFrom: ["taskId"],
      },
      due: {
        label: "A task is due",
        kind: "date",
        fields: [],
        idFrom: ["taskId"],
        due: (call, dates) => dates.map((date) => ({ orgId: call.orgId, taskId: 1, date })),
      },
    },
    actions: {
      create: {
        label: { en: "Create a task", cs: "Vytvořit úkol" },
        params: [
          { key: "project", label: "Project", kind: "choice", required: true, choices: (call) => [{ value: String(call.orgId * 10), label: "Seminars" }] },
          { key: "title", label: "Title", kind: "text", required: true },
          { key: "assignees", label: "Assignees", kind: "people" },
          { key: "days", label: "Due in days", kind: "number" },
        ],
        returns: [{ path: "ref", label: "The task", kind: "ref" }],
        run: (call, params) => {
          ran.push({ as: call.userId, ...params });
          return { ref: "task:7" };
        },
      },
    },
  });

  it("describes itself in the caller's language, with choices from the caller's org", async () => {
    const catalog = await automation.catalog({ userId: 1, orgId: 2 }, { language: "cs" });
    expect(catalog.triggers.map((t) => [t.key, t.label, t.kind])).toEqual([
      ["completed", "Úkol je hotový", "event"],
      ["due", "A task is due", "date"],
    ]);
    expect(catalog.triggers[0]!.fields).toEqual([
      { path: "assigneeId", label: "Assignee", kind: "person" },
      { path: "priority", label: "Priority", choices: [{ value: "high", label: "Vysoká" }] },
      { path: "projectId", label: "Project", kind: "choice", choices: [{ value: "20", label: "Seminars" }] },
    ]);
    expect(catalog.actions[0]).toMatchObject({ key: "create", label: "Vytvořit úkol", returns: [{ path: "ref", label: "The task", kind: "ref" }] });
    expect(catalog.actions[0]!.params[0]).toEqual({
      key: "project",
      label: "Project",
      kind: "choice",
      required: true,
      choices: [{ value: "20", label: "Seminars" }],
    });
  });

  it("checks params before running and hands back the result", async () => {
    const call = { userId: 9, orgId: 2 };
    const input = { action: "create", payload: {}, language: "en", ruleId: 1 };
    expect(await automation.automate(call, { ...input, params: { project: "20", title: "Follow up", assignees: "3, 4,3", days: "2" } })).toEqual({
      result: { ref: "task:7" },
    });
    expect(ran).toEqual([{ as: 9, project: "20", title: "Follow up", assignees: [3, 4], days: 2 }]);
    await expect(automation.automate(call, { ...input, params: { project: "99", title: "x" } })).rejects.toThrow(/not a valid choice/);
    await expect(automation.automate(call, { ...input, params: { project: "20" } })).rejects.toThrow(/"title" is required/);
    await expect(automation.automate(call, { ...input, action: "nope", params: {} })).rejects.toBeInstanceOf(AutomationParamError);
  });

  it("finds the records due on dates for date triggers only", async () => {
    expect(await automation.due({ userId: 9, orgId: 2 }, { trigger: "due", dates: ["2026-12-08"] })).toEqual([{ orgId: 2, taskId: 1, date: "2026-12-08" }]);
    await expect(automation.due({ userId: 9, orgId: 2 }, { trigger: "completed", dates: [] })).rejects.toThrow(/no date trigger/);
  });

  it("coerces each kind of param", () => {
    expect(coerceParam({ key: "p", kind: "person" }, "{assigneeId}".replace("{assigneeId}", "5"))).toBe(5);
    expect(() => coerceParam({ key: "p", kind: "person" }, "{assigneeId}")).toThrow(/not a valid person/);
    expect(coerceParam({ key: "p", kind: "people" }, [[3, 4], "5", 3])).toEqual([3, 4, 5]);
    expect(coerceParam({ key: "b", kind: "boolean" }, "true")).toBe(true);
    expect(coerceParam({ key: "d", kind: "date" }, "2027-03-01T22:30:00.000Z")).toBe("2027-03-01");
    expect(() => coerceParam({ key: "d", kind: "date" }, "soon")).toThrow(/not a valid date/);
    expect(coerceParam({ key: "r", kind: "ref" }, "client:4")).toBe("client:4");
    expect(() => coerceParam({ key: "r", kind: "ref" }, "client")).toThrow();
    expect(coerceParam({ key: "t", kind: "text" }, "")).toBeUndefined();
  });
});

describe("triggers checked against the contract", () => {
  const contract = {
    id: "jobs",
    events: {
      finished: z.object({ jobId: z.number(), urgent: z.boolean().optional(), site: z.object({ name: z.string() }).nullable() }),
      changed: { payload: z.object({ jobId: z.number() }), live: true },
    },
  };
  it("takes kinds from the payload and refuses fields it doesn't have", () => {
    const checked = checkTriggers(contract, {
      finished: {
        label: "Done",
        fields: [
          { path: "urgent", label: "Urgent" },
          { path: "site.name", label: "Site" },
        ],
        idFrom: ["jobId"],
      },
      changed: { label: "Changed", fields: [], idFrom: ["jobId"] },
      due: { label: "Due", kind: "date", fields: [{ path: "anything", label: "?" }], idFrom: ["x"] },
    });
    expect(checked.finished!.fields).toEqual([
      { path: "urgent", label: "Urgent", kind: "boolean" },
      { path: "site.name", label: "Site" },
    ]);
    expect(() => checkTriggers(contract, { finished: { label: "Done", fields: [{ path: "owner", label: "Owner" }], idFrom: ["jobId"] } })).toThrow(
      /"owner" of trigger "finished" isn't in the finished event's payload/,
    );
    expect(() => checkTriggers(contract, { started: { label: "Started", fields: [], idFrom: ["jobId"] } })).toThrow(/no event of that name/);
  });
});
