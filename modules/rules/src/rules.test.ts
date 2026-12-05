import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rulesContract } from "./contract.js";
import { createRulesServer, fill, matches } from "./server.js";

// A stand-in for the files module: "attach" emits `attached`.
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

const emailed: { as: number; to: string; text: string }[] = [];
const disabled: string[] = [];
let failing = false;

function setup() {
  const t = createTestHost([
    docs,
    createRulesServer({
      triggers: {
        "docs.attached": {
          label: "A document is attached",
          contract: docsContract,
          event: "attached",
          fields: ["ref", "name"],
          orgOf: (p: { orgId: number }) => p.orgId,
          eventId: (p: { id: number; ref: string }) => `${p.id}@${p.ref}`,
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
      actorOf: (orgId) => (orgId === 1 ? { userId: 9, sessionId: "automation-1" } : null),
      onDisabled: (rule, _org, error) => void disabled.push(`${rule.name}: ${error}`),
    }),
  ]);
  return { ...t, rules: t.host.client(rulesContract), docs: t.host.client(docsContract) };
}

describe("conditions and placeholders", () => {
  it("evaluates conditions on the payload and fills params", () => {
    const p = { ref: "client:4", name: "Contract.pdf", task: { labels: ["urgent"] } };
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
    expect(fill({ text: "New file {name} on {ref}", n: 3, unknown: "{nope}" }, p)).toEqual({
      text: "New file Contract.pdf on client:4",
      n: 3,
      unknown: "{nope}",
    });
  });
});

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

  it("refuses unknown triggers and actions", async () => {
    const { rules, as } = setup();
    await expect(rules.commands.save(as(1, 1), { name: "x", trigger: "nope", conditions: [], actions: [{ type: "email", params: {} }] })).rejects.toThrow(
      /unknown trigger/,
    );
    await expect(
      rules.commands.save(as(1, 1), { name: "x", trigger: "docs.attached", conditions: [], actions: [{ type: "sms", params: {} }] }),
    ).rejects.toThrow(/unknown action/);
    expect((await rules.queries.catalog(as(1, 1), {})).triggers[0]).toEqual({ key: "docs.attached", label: "A document is attached", fields: ["ref", "name"] });
  });
});
