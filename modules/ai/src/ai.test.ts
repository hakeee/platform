import { fakeProvider } from "@hakeee/ai";
import { createTestHost, testOrgOf } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { aiContract } from "./contract.js";
import { createAiServer } from "./server.js";

const authorize = async (caller: { userId: number }, action: string) => action !== "ai:manage" || caller.userId === 1;
const tasks = { lessonNote: { id: "lesson-note", label: "Lesson note", system: "Write a short lesson note.", facts: ["lesson", "dog"] } };

function setup(providers = [fakeProvider((r) => `Draft from: ${r.messages[1]!.content.split("\n")[1]}`)]) {
  const t = createTestHost([createAiServer({ providers, tasks, orgOf: testOrgOf })], { authorize: authorize as never });
  return { ...t, ai: t.host.client(aiContract) };
}

describe("ai module", () => {
  it("drafts with the local model and logs usage without text", async () => {
    const { ai, as, sqlite } = setup();
    const status = await ai.queries.status(as(2, 1), {});
    expect(status).toMatchObject({ enabled: true, allowCloud: false, provider: { kind: "local" }, tasks: [{ key: "lessonNote", label: "Lesson note" }] });
    const d = await ai.commands.draft(as(2, 1), { task: "lessonNote", language: "en", facts: { dog: "Rex", phone: "777 123 456" } });
    expect(d.text).toBe("Draft from: - dog: Rex");
    const rows = sqlite.prepare("SELECT * FROM ai_usage").all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Rex");
    expect(await ai.queries.usage(as(1, 1), {})).toMatchObject([{ task: "lesson-note", calls: 1, failed: 0 }]);
    await expect(ai.queries.usage(as(2, 1), {})).rejects.toThrow(/ai:manage/);
    await expect(ai.commands.draft(as(2, 1), { task: "nope", language: "en" })).rejects.toThrow(/unknown AI task/);
  });

  it("uses a cloud model only after the org records consent, per org", async () => {
    const { ai, as } = setup([fakeProvider(() => "cloud text", { kind: "cloud" })]);
    await expect(ai.commands.draft(as(2, 1), { task: "lessonNote", language: "cs" })).rejects.toThrow(/no consent/);
    expect((await ai.queries.status(as(2, 1), {})).provider).toBeNull();
    await expect(ai.commands.saveSettings(as(1, 1), { enabled: true, allowCloud: true })).rejects.toThrow(/consent text/);
    const s = await ai.commands.saveSettings(as(1, 1), { enabled: true, allowCloud: true, consentText: "Text may be sent to the provider for drafting." });
    expect(s).toMatchObject({ allowCloud: true, consentBy: 1 });
    expect((await ai.commands.draft(as(2, 1), { task: "lessonNote", language: "cs" })).kind).toBe("cloud");
    await expect(ai.commands.draft(as(2, 2), { task: "lessonNote", language: "cs" })).rejects.toThrow(/no consent/);
    expect(await ai.commands.saveSettings(as(1, 1), { enabled: true, allowCloud: false })).toMatchObject({ allowCloud: false, consentBy: null });
  });

  it("can be switched off per org", async () => {
    const { ai, as } = setup();
    await expect(ai.commands.saveSettings(as(2, 1), { enabled: false, allowCloud: false })).rejects.toThrow(/ai:manage/);
    await ai.commands.saveSettings(as(1, 1), { enabled: false, allowCloud: false });
    await expect(ai.commands.draft(as(2, 1), { task: "lessonNote", language: "en" })).rejects.toThrow(/switched off/);
    expect((await ai.commands.draft(as(2, 2), { task: "lessonNote", language: "en" })).kind).toBe("local");
  });
});
