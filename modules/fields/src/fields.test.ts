import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { fieldsContract } from "./contract.js";
import { createFieldsServer } from "./server.js";

// User 1 manages fields; user 4 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => action !== "fields:manage" || caller.userId === 1;
const updates: { ref: string; changed: string[] }[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [fieldsContract],
  setup: (ctx) => ctx.on(fieldsContract, "updated", (_c, p) => void updates.push({ ref: p.ref, changed: p.changed })),
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  updates.length = 0;
  const t = createTestHost(
    [
      createFieldsServer({
        types: {
          client: { label: { en: "Client", cs: "Klient" }, access: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 4 && ref.id === "5") },
          task: { label: "Task", access: () => true },
        },
      }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  return { ...t, fields: t.host.client(fieldsContract) };
}
const clientFields = [
  { key: "level", label: "Level", kind: "choice" as const, choices: ["Beginner", "Advanced"], required: true },
  { key: "since", label: "Member since", kind: "date" as const },
  { key: "newsletter", label: "Newsletter", kind: "yesNo" as const },
];

describe("custom fields", () => {
  it("lets managers define fields per record type and org, value kinds only", async () => {
    const { fields, as } = setup();
    await expect(fields.commands.saveDefinitions(as(3, 1), { type: "client", fields: clientFields })).rejects.toThrow(/fields:manage/);
    await expect(fields.commands.saveDefinitions(as(1, 1), { type: "invoice", fields: [] })).rejects.toThrow(/no custom fields/);
    await expect(fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: [{ key: "s", label: "Sign", kind: "signature" }] })).rejects.toThrow(
      /hold values/,
    );
    await fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: clientFields });
    expect((await fields.queries.definitions(as(3, 1), { language: "cs" })).map((d) => [d.type, d.label, d.fields.length])).toEqual([
      ["client", "Klient", 3],
      ["task", "Task", 0],
    ]);
    expect((await fields.queries.definitions(as(3, 2), { type: "client" }))[0]!.fields).toEqual([]);
  });

  it("sets values on records the caller may change, checked, partly, and tells rules what changed", async () => {
    const { fields, as } = setup();
    await fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: clientFields });
    await expect(fields.commands.setValues(as(4, 1), { ref: "client:5", values: { level: "Beginner" } })).rejects.toThrow(/no such record/);
    await expect(fields.commands.setValues(as(3, 1), { ref: "client:4", values: { level: "Expert" } })).rejects.toThrow(/don't fit: level/);
    await expect(fields.commands.setValues(as(3, 1), { ref: "client:4", values: { colour: "red" } })).rejects.toThrow(/no such fields: colour/);
    const v = await fields.commands.setValues(as(3, 1), { ref: "client:4", values: { level: "Advanced", since: "2024-03-01" } });
    expect(v).toMatchObject({ values: { level: "Advanced", since: "2024-03-01" }, updatedBy: 3 });
    expect((await fields.commands.setValues(as(2, 1), { ref: "client:4", values: { newsletter: true, since: null } })).values).toEqual({
      level: "Advanced",
      newsletter: true,
    });
    expect(updates).toEqual([
      { ref: "client:4", changed: ["level", "since"] },
      { ref: "client:4", changed: ["newsletter", "since"] },
    ]);
    expect(await fields.queries.find(as(3, 1), { type: "client", key: "level", value: "Advanced" })).toEqual(["client:4"]);

    // A field removed hides its value; brought back, it's there again.
    await fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: clientFields.slice(1) });
    expect((await fields.queries.values(as(3, 1), { ref: "client:4" })).values).toEqual({ newsletter: true });
    await fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: clientFields });
    expect((await fields.queries.values(as(3, 1), { ref: "client:4" })).values.level).toBe("Advanced");
  });

  it("is a source for rules and the assistant, and forgets a client on erasure", async () => {
    const { fields, as } = setup();
    await fields.commands.saveDefinitions(as(1, 1), { type: "client", fields: clientFields });
    await fields.commands.automate(as(1, 1), {
      action: "set",
      params: { record: "client:4", field: "Level", value: "Beginner" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    await fields.commands.automate(as(1, 1), {
      action: "set",
      params: { record: "client:4", field: "newsletter", value: "ano" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    const [item] = await fields.queries.context(as(3, 1), { refs: ["client:4"], language: "cs" });
    expect(item).toMatchObject({ title: "Další údaje", facts: { Level: "Beginner", Newsletter: "ano" } });
    expect((await privacy!.run("export", as(1), "client", 4))[0]!.result).toMatchObject({
      customFields: [{ values: { level: "Beginner", newsletter: true } }],
    });
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "fields", result: { removed: 1 } }]);
  });
});
