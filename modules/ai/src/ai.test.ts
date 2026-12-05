import { fakeProvider } from "@hakeee/ai";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { knowledgeQuery, rankPassages } from "@hakeee/module-kit/knowledge";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { aiContract } from "./contract.js";
import { createAiServer } from "./server.js";

const authorize = async (caller: { userId: number }, action: string) => action !== "ai:manage" || caller.userId === 1;
const tasks = { lessonNote: { id: "lesson-note", label: "Lesson note", system: "Write a short lesson note.", facts: ["lesson", "dog"] } };

function setup(providers = [fakeProvider((r) => `Draft from: ${r.messages[1]!.content.split("\n")[1]}`)]) {
  const t = createTestHost([createAiServer({ providers, tasks })], { authorize: authorize as never });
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

  it("drafts from the knowledge base and answers questions from it only, as the caller", async () => {
    // A knowledge source: a module with a `knowledge` query. Org 2 has its own page.
    const docsContract = defineContract({ id: "docs", version: 1, queries: { knowledge: knowledgeQuery } });
    const pages = [
      { org: 1, ref: "doc:1", title: "Recall", heading: "On a long line", text: "Reward every return with a treat." },
      { org: 1, ref: "doc:2", title: "Price list", heading: null, text: "A lesson is 450 CZK." },
      { org: 2, ref: "doc:3", title: "Recall (other org)", heading: null, text: "Never reward recall." },
    ];
    const docs = defineServerModule({
      contract: docsContract,
      implement: () => ({
        queries: {
          knowledge: (call, { query, limit, refs }) => {
            const mine = pages.filter((p) => p.org === call.orgId && (!refs || refs.includes(p.ref)));
            // Like snippets: hand-picked pages come whole when there's nothing to search for.
            const found = refs && !query.trim() ? mine.map((p) => ({ ...p, score: 0 })) : rankPassages(query, mine, limit);
            return found.map(({ org: _, ...p }) => ({ ...p, link: { module: "docs", page: "page", params: { id: p.ref.slice(4) } } }));
          },
        },
      }),
    });
    const prompts: string[] = [];
    const provider = fakeProvider((r) => (prompts.push(r.messages[1]!.content), "Reward each return [1]."));
    const t = createTestHost([docs, createAiServer({ providers: [provider], tasks, knowledge: [docsContract] })], { authorize: authorize as never });
    const ai = t.host.client(aiContract);

    expect((await ai.queries.status(t.as(2, 1), {})).knowledge).toBe(true);
    const answer = await ai.commands.ask(t.as(2, 1), { question: "How do we reward recall?", language: "en" });
    expect(answer).toMatchObject({ text: "Reward each return [1].", kind: "local", sources: [{ ref: "doc:1", title: "Recall", heading: "On a long line", link: { module: "docs", page: "page", params: { id: "1" } } }] });
    expect(prompts[0]).toContain("[1] Recall — On a long line\nReward every return with a treat.");
    expect(prompts[0]).not.toContain("other org");
    expect(answer.general).toBe(false);
    // Nothing on it: a general answer, marked, without passages.
    const general = await ai.commands.ask(t.as(2, 1), { question: "Where do we park?", language: "en" });
    expect(general).toMatchObject({ general: true, sources: [], kind: "local" });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("knowledge base");
    const used = t.sqlite.prepare("SELECT task FROM ai_usage ORDER BY id").all() as { task: string }[];
    expect(used.map((u) => u.task)).toEqual(["knowledge-answer", "general-answer"]);

    const draft = await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", facts: { lesson: "recall" }, knowledge: {} });
    expect(draft.sources.map((s) => s.ref)).toEqual(["doc:1"]);
    const picked = await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", knowledge: { refs: ["doc:2"] } });
    expect(picked.sources.map((s) => s.ref)).toEqual(["doc:2"]);
    expect(prompts.at(-1)).toContain("A lesson is 450 CZK.");
    // Without `knowledge` a draft doesn't search.
    expect((await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", facts: { lesson: "recall" } })).sources).toEqual([]);
  });

  it("answers from the knowledge base only when the app asks for that", async () => {
    const docsContract = defineContract({ id: "docs", version: 1, queries: { knowledge: knowledgeQuery } });
    const docs = defineServerModule({ contract: docsContract, implement: () => ({ queries: { knowledge: () => [] } }) });
    let asked = 0;
    const t = createTestHost([docs, createAiServer({ providers: [fakeProvider(() => (asked++, "x"))], tasks, knowledge: [docsContract], answerFallback: "none" })]);
    expect(await t.host.client(aiContract).commands.ask(t.as(2, 1), { question: "Where do we park?", language: "en" })).toMatchObject({ text: "", general: true, provider: null });
    expect(asked).toBe(0);
  });

  it("refuses a knowledge source without a knowledge query", () => {
    const plain = defineContract({ id: "plain", version: 1 });
    expect(() => createAiServer({ providers: [], tasks, knowledge: [plain] })).toThrow(/no knowledge query/);
  });
});
