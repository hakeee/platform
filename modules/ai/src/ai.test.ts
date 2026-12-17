import { fakeProvider, fakeTranscriber, type Provider, type Transcriber } from "@hakeee/ai";
import websocket from "@fastify/websocket";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { contextQuery, knowledgeQuery, rankPassages } from "@hakeee/module-kit/knowledge";
import { defineRecords, lookupQuery, matchesQuery } from "@hakeee/module-kit/records";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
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
    // Only local models here: there's no cloud to allow.
    expect((await ai.queries.status(as(2, 1), {})).cloudAvailable).toBe(false);
    await expect(ai.commands.saveSettings(as(1, 1), { enabled: true, allowCloud: true, consentText: "ok" })).rejects.toThrow(/no cloud model/);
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
    expect(answer).toMatchObject({
      text: "Reward each return [1].",
      kind: "local",
      sources: [{ ref: "doc:1", title: "Recall", heading: "On a long line", link: { module: "docs", page: "page", params: { id: "1" } } }],
    });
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
    // Picked pages come whole even when the facts would search for something else.
    const both = await ai.commands.draft(t.as(2, 1), {
      task: "lessonNote",
      language: "en",
      facts: { lesson: "recall" },
      knowledge: { refs: ["doc:1", "doc:2"] },
    });
    expect(both.sources.map((s) => s.ref)).toEqual(["doc:1", "doc:2"]);
    // Without `knowledge` a draft doesn't search.
    expect((await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", facts: { lesson: "recall" } })).sources).toEqual([]);
  });

  it("answers from the knowledge base only when the app asks for that", async () => {
    const docsContract = defineContract({ id: "docs", version: 1, queries: { knowledge: knowledgeQuery } });
    const docs = defineServerModule({ contract: docsContract, implement: () => ({ queries: { knowledge: () => [] } }) });
    let asked = 0;
    const t = createTestHost([
      docs,
      createAiServer({ providers: [fakeProvider(() => (asked++, "x"))], tasks, knowledge: [docsContract], answerFallback: "none" }),
    ]);
    expect(await t.host.client(aiContract).commands.ask(t.as(2, 1), { question: "Where do we park?", language: "en" })).toMatchObject({
      text: "",
      general: true,
      provider: null,
    });
    expect(asked).toBe(0);
  });

  it("refuses a knowledge source without a knowledge query", () => {
    const plain = defineContract({ id: "plain", version: 1 });
    expect(() => createAiServer({ providers: [], tasks, knowledge: [plain] })).toThrow(/no knowledge query/);
  });

  it("keeps the org's prompts and people's own, each editable by whom it belongs to", async () => {
    let privacy!: ServerContext<any, any, any>["privacy"];
    const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });
    const t = createTestHost([createAiServer({ providers: [fakeProvider(() => "x")], tasks }), coordinator], { authorize: authorize as never });
    const ai = t.host.client(aiContract);
    const keys = async (user: number, org = 1) =>
      (await ai.queries.prompts(t.as(user, org), { language: "cs" })).map((p) => `${p.key}|${p.name}|${p.scope}|${p.editable}`);

    expect(await keys(2)).toEqual(["assistant|Asistent|builtin|false", "task:lessonNote|Lesson note|app|false"]);
    await expect(ai.commands.savePrompt(t.as(2, 1), { name: "Reply to a client", system: "Write a friendly reply.", scope: "org" })).rejects.toThrow(
      /ai:manage/,
    );
    const org = await ai.commands.savePrompt(t.as(1, 1), {
      name: "Reply to a client",
      system: "Write a friendly reply.",
      scope: "org",
      knowledge: true,
      tags: ["replies"],
    });
    expect(org).toMatchObject({ scope: "org", editable: true, knowledge: true, tags: ["replies"], system: "Write a friendly reply." });
    const mine = await ai.commands.savePrompt(t.as(2, 1), { name: "Bullet summary", system: "Summarize in bullets.", scope: "mine" });
    expect(await keys(2)).toEqual([...(await keys(3)).slice(0, 3), `${mine.key}|Bullet summary|mine|true`]);
    expect((await keys(2)).at(2)).toBe(`${org.key}|Reply to a client|org|false`);
    // Others don't see my prompts; other orgs don't see the org's.
    expect(await keys(3)).toHaveLength(3);
    expect(await keys(2, 2)).toHaveLength(2);
    const id = Number(mine.key.slice(7));
    await expect(ai.commands.savePrompt(t.as(3, 1), { id, name: "Mine now", system: "x", scope: "mine" })).rejects.toThrow(/no such prompt/);
    await expect(ai.commands.savePrompt(t.as(2, 1), { id: Number(org.key.slice(7)), name: "Changed", system: "x", scope: "org" })).rejects.toThrow(/ai:manage/);
    expect(await ai.commands.savePrompt(t.as(2, 1), { id, name: "Bullets", system: "Summarize in three bullets.", scope: "mine" })).toMatchObject({
      name: "Bullets",
    });
    await expect(ai.commands.removePrompt(t.as(2, 1), { id: Number(org.key.slice(7)) })).rejects.toThrow(/ai:manage/);

    expect(await privacy.run("export", t.as(1, 1), "user", 2)).toEqual([
      { module: "ai", result: { aiPrompts: [{ name: "Bullets", system: "Summarize in three bullets." }] } },
    ]);
    expect(await privacy.run("erase", t.as(1, 1), "user", 1)).toEqual([{ module: "ai", result: { anonymized: 1, deleted: 0 } }]);
    expect(await privacy.run("erase", t.as(1, 1), "user", 2)).toEqual([{ module: "ai", result: { anonymized: 0, deleted: 1 } }]);
    expect(await keys(2)).toHaveLength(3);
    expect(await ai.commands.removePrompt(t.as(1, 1), { id: Number(org.key.slice(7)) })).toEqual({ ok: true });
  });

  it("converses with a picked prompt about the app's records, drawing on the knowledge base", async () => {
    // A context source: the app's clients, per org, and what it says about them.
    const clientsContract = defineContract({ id: "clients", version: 1, queries: { context: contextQuery } });
    const people = [
      { org: 1, id: 4, name: "Anna Malá", dog: "Rex" },
      { org: 2, id: 5, name: "Other org's client", dog: "Max" },
    ];
    const clients = defineServerModule({
      contract: clientsContract,
      implement: () => ({
        queries: {
          context: (call, { refs, query }) =>
            people
              .filter((p) => p.org === call.orgId && (refs ? refs.includes(`client:${p.id}`) : p.name.toLowerCase().includes(query!.toLowerCase())))
              .map((p) => ({ ref: `client:${p.id}`, title: `Client ${p.name}`, facts: { dog: p.dog }, text: "", link: null })),
        },
      }),
    });
    const docsContract = defineContract({ id: "docs", version: 1, queries: { knowledge: knowledgeQuery } });
    const docs = defineServerModule({
      contract: docsContract,
      implement: () => ({
        queries: {
          knowledge: (_call, { query, limit }) =>
            rankPassages(query, [{ ref: "doc:1", title: "Replies", heading: null, text: "Sign replies with the trainer's first name." }], limit),
        },
      }),
    });
    // A second source saying something about the same client, like notes.
    const memosContract = defineContract({ id: "memos", version: 1, queries: { context: contextQuery } });
    const memos = defineServerModule({
      contract: memosContract,
      implement: () => ({
        queries: {
          context: (_call, { refs = [] }) =>
            refs.filter((r) => r === "client:4").map((ref) => ({ ref, title: "Notes", facts: {}, text: "Recall 8 of 10.", link: null })),
        },
      }),
    });
    const seen: { role: string; content: string }[][] = [];
    const provider = fakeProvider(
      (r) => (
        seen.push(r.messages.map((m) => ({ role: m.role, content: m.content }))),
        seen.length === 1 ? "Hi Anna, Rex did well. — Eva [1]" : "Rex did well. — Eva"
      ),
    );
    // A record source with a lookup only: found to attach, through the same search as every picker.
    const placesContract = defineContract({ id: "places", version: 1, queries: { lookup: lookupQuery } });
    const places = defineServerModule({
      contract: placesContract,
      implement: () => {
        const halls = [{ id: 1, label: "Brno hall" }];
        const records = defineRecords({
          place: {
            label: { en: "Place", cs: "Místo" },
            search: (_call, query) => halls.filter((h) => matchesQuery(h.label, query)),
            get: (_call, ids) => halls.filter((h) => ids.includes(String(h.id))),
          },
        });
        return { queries: { lookup: records.lookup } };
      },
    });
    const t = createTestHost(
      [
        clients,
        memos,
        docs,
        places,
        createAiServer({ providers: [provider], tasks, knowledge: [docsContract], context: [clientsContract, memosContract], lookup: [placesContract] }),
      ],
      { authorize: authorize as never },
    );
    const ai = t.host.client(aiContract);

    expect((await ai.queries.status(t.as(2, 1), {})).context).toBe(true);
    expect(await ai.queries.findContext(t.as(2, 1), { query: "anna", language: "en" })).toEqual([{ ref: "client:4", title: "Client Anna Malá", link: null }]);
    expect(await ai.queries.findContext(t.as(2, 2), { query: "anna", language: "en" })).toEqual([]);
    expect(await ai.queries.findContext(t.as(2, 1), { query: "hall", language: "cs" })).toEqual([{ ref: "place:1", title: "Místo Brno hall", link: null }]);
    expect(await ai.queries.findContext(t.as(2, 1), { refs: ["client:4", "client:5"], language: "en" })).toEqual([
      { ref: "client:4", title: "Client Anna Malá", link: null },
    ]);

    const prompt = await ai.commands.savePrompt(t.as(2, 1), {
      name: "Client reply",
      system: "Write a short reply to the client.",
      scope: "mine",
      knowledge: true,
    });
    const question = { role: "user" as const, content: "Write how the replies should be signed for Rex's owner." };
    const first = await ai.commands.chat(t.as(2, 1), { prompt: prompt.key, language: "en", messages: [question], context: ["client:4", "client:5"] });
    expect(first).toMatchObject({
      text: "Hi Anna, Rex did well. — Eva [1]",
      general: false,
      sources: [{ ref: "doc:1" }],
      context: [{ ref: "client:4", title: "Client Anna Malá" }],
    });
    expect(seen[0]![0]!.content).toMatch(/^Write a short reply to the client\./);
    expect(seen[0]![0]!.content).toContain("## Client Anna Malá\n- dog: Rex\nNotes:\nRecall 8 of 10.");
    expect(seen[0]![0]!.content).not.toContain("Max");
    expect(seen[0]![0]!.content).toContain("[1] Replies\nSign replies");

    // Refining: the whole conversation goes back; the knowledge is still found through the first question.
    const refined = await ai.commands.chat(t.as(2, 1), {
      prompt: prompt.key,
      language: "en",
      messages: [question, { role: "assistant", content: first.text }, { role: "user", content: "Shorter." }],
      context: ["client:4"],
    });
    expect(refined.sources).toHaveLength(1);
    expect(seen[1]!.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(seen[1]!.at(-1)!.content).toBe("Shorter.");
    const used = t.sqlite.prepare("SELECT task FROM ai_usage ORDER BY id").all() as { task: string }[];
    expect(used.map((u) => u.task)).toEqual(["custom", "custom"]);

    // The built-in assistant by default; knowledge can be turned off; someone else's prompt is unknown.
    await ai.commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "user", content: "Hello" }], knowledge: { enabled: false } });
    expect(seen[2]![0]!.content).toMatch(/^You help a team/);
    expect(seen[2]![0]!.content).not.toContain("knowledge base:");
    await expect(ai.commands.chat(t.as(3, 1), { prompt: prompt.key, language: "en", messages: [question] })).rejects.toThrow(/unknown prompt/);
    await expect(ai.commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "assistant", content: "x" }] })).rejects.toThrow(/person's message/);
  });

  it("lets the org switch tasks and sources off, and asks clients before their details go to AI", async () => {
    const clientsContract = defineContract({ id: "clients", version: 1, queries: { context: contextQuery } });
    const people = [
      { id: 4, name: "Anna Malá", dog: "Rex", ai: true as boolean | null },
      { id: 5, name: "Ben Novák", dog: "Max", ai: null as boolean | null },
      { id: 6, name: "Cyril Malý", dog: "Bart", ai: false as boolean | null },
    ];
    const clients = defineServerModule({
      contract: clientsContract,
      implement: () => ({
        queries: {
          context: (_call, { refs, query }) =>
            people
              .filter((p) => (refs ? refs.includes(`client:${p.id}`) : p.name.toLowerCase().includes(query!.toLowerCase())))
              .map((p) => ({ ref: `client:${p.id}`, title: `Client ${p.name}`, facts: { dog: p.dog }, text: "", link: null })),
        },
      }),
    });
    const prompts: string[] = [];
    const provider = fakeProvider((r) => (prompts.push(r.messages.map((m) => m.content).join("\n")), "ok"));
    const asked: number[] = [];
    const t = createTestHost(
      [
        clients,
        createAiServer({
          providers: [provider],
          tasks,
          context: [clientsContract],
          consent: {
            types: ["client"],
            of: (call, refs) => (asked.push(call.userId), Object.fromEntries(refs.map((r) => [r, people.find((p) => `client:${p.id}` === r)?.ai ?? null]))),
          },
        }),
      ],
      { authorize: authorize as never },
    );
    const ai = t.host.client(aiContract);
    // Only with a yes (the default): Anna agreed, Ben wasn't asked, Cyril refused.
    expect(await ai.queries.consent(t.as(2, 1), { refs: ["client:4", "client:5", "client:6", "doc:1"] })).toEqual([
      { ref: "client:4", allowed: true, given: true },
      { ref: "client:5", allowed: false, given: null },
      { ref: "client:6", allowed: false, given: false },
      { ref: "doc:1", allowed: true, given: null },
    ]);
    expect(asked).toEqual([2]);
    // A draft about Anna gets her records; about Ben it's refused.
    await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", about: ["client:4"] });
    expect(prompts.at(-1)).toContain("## Client Anna Malá\n- dog: Rex");
    await expect(ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en", about: ["client:5"] })).rejects.toThrow(/no consent to AI for client:5/);
    // A conversation leaves Ben out and says so; search doesn't offer him.
    const reply = await ai.commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "user", content: "Hi" }], context: ["client:4", "client:5"] });
    expect(reply.context.map((c) => c.ref)).toEqual(["client:4"]);
    expect(reply.withheld).toEqual(["client:5"]);
    expect(prompts.at(-1)).not.toContain("Ben");
    expect((await ai.queries.findContext(t.as(2, 1), { query: "n", language: "en" })).map((c) => c.ref)).toEqual(["client:4"]);

    // Unless they said no: Ben counts, Cyril still doesn't.
    await ai.commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, subjects: "optOut" });
    expect((await ai.queries.consent(t.as(2, 1), { refs: ["client:5", "client:6"] })).map((c) => c.allowed)).toEqual([true, false]);

    // Switched off: the task, and the clients source (the model stops seeing them).
    await expect(ai.commands.saveSettings(t.as(2, 1), { enabled: true, allowCloud: false, disabledTasks: ["lessonNote"] })).rejects.toThrow(/ai:manage/);
    await ai.commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, disabledTasks: ["lessonNote"], disabledSources: ["clients"] });
    const status = await ai.queries.status(t.as(2, 1), {});
    expect(status).toMatchObject({
      tasks: [{ key: "lessonNote", enabled: false }],
      context: false,
      sources: [{ id: "clients", kind: "context", enabled: false }],
      consentTypes: ["client"],
      subjects: "optOut",
    });
    await expect(ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en" })).rejects.toThrow(/switched off/);
    const blind = await ai.commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "user", content: "Hi" }], context: ["client:4"] });
    expect(blind.context).toEqual([]);
    // Another org keeps its own settings.
    expect((await ai.queries.status(t.as(2, 2), {})).tasks[0]!.enabled).toBe(true);

    // A withdrawn yes: the kept conversations about them go.
    await ai.commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, disabledTasks: [], disabledSources: [] });
    await ai.commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "user", content: "Hi" }], context: ["client:4"], save: true });
    expect((await ai.queries.conversations(t.as(2, 1), {})).length).toBe(1);
    expect(await ai.commands.forget(t.as(1, 1), { ref: "client:4" })).toEqual({ removed: 1 });
    expect(await ai.queries.conversations(t.as(2, 1), {})).toEqual([]);
  });

  it("drops citations with no passage behind them", async () => {
    const t = createTestHost([createAiServer({ providers: [fakeProvider(() => "Rex is afraid of bikes [1]. Recall works [2].")], tasks })], {
      authorize: authorize as never,
    });
    const reply = await t.host.client(aiContract).commands.chat(t.as(2, 1), { language: "en", messages: [{ role: "user", content: "Hi" }] });
    expect(reply.text).toBe("Rex is afraid of bikes. Recall works.");
  });

  it("refuses a context source without a context query", () => {
    const plain = defineContract({ id: "plain", version: 1 });
    expect(() => createAiServer({ providers: [], tasks, context: [plain] })).toThrow(/no context query/);
  });
});

describe("ai for rules", () => {
  it("writes with a prompt about the event's record, and hands the text on", async () => {
    const clientsContract = defineContract({ id: "clients", version: 1, queries: { context: contextQuery } });
    const clients = defineServerModule({
      contract: clientsContract,
      implement: () => ({
        queries: {
          context: (call, { refs = [] }) =>
            refs.includes("client:4") && call.orgId === 1 ? [{ ref: "client:4", title: "Client Anna Malá", facts: { dog: "Rex" }, text: "", link: null }] : [],
        },
      }),
    });
    const seen: string[] = [];
    const provider = fakeProvider((r) => {
      seen.push(r.messages.map((m) => m.content).join("\n"));
      return "Dear Anna, Rex did great.";
    });
    const t = createTestHost([clients, createAiServer({ providers: [provider], tasks, context: [clientsContract] })], { authorize: authorize as never });
    const ai = t.host.client(aiContract);
    const catalog = await ai.queries.automation(t.as(2, 1), { language: "cs" });
    expect(catalog.actions.map((a) => [a.key, a.label])).toEqual([["write", "Napsat s AI (koncept, shrnutí, přehled)"]]);
    expect(catalog.actions[0]!.params[0]!.choices!.map((c) => c.value)).toEqual(["assistant", "task:lessonNote"]);

    const { result } = await ai.commands.automate(t.as(9, 1), {
      action: "write",
      params: { instruction: "A short thank-you after today's lesson.", about: "client:4" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    expect(result).toEqual({ text: "Dear Anna, Rex did great." });
    expect(seen[0]).toContain("Client Anna Malá");
    expect(seen[0]).toContain("Rex");
    expect(t.sqlite.prepare("SELECT user_id FROM ai_usage").all()).toEqual([{ user_id: 9 }]);
  });
});

describe("streaming routes", () => {
  it("streams drafts and conversation turns as the caller, with what the turn drew on in a header", async () => {
    const t = setup([fakeProvider((r) => `Answer to ${r.messages.at(-1)!.content.split("\n").at(-1)}`)]);
    const app = Fastify();
    await app.register(t.host.routes, { prefix: "/m" });
    const post = (url: string, payload: unknown, user?: number) =>
      app.inject({ method: "POST", url: `/m/ai${url}`, payload: payload as object, headers: user ? { "x-test-user": String(user), "x-test-org": "1" } : {} });
    const turn = { prompt: "assistant", language: "en", messages: [{ role: "user", content: "hello" }] };

    expect((await post("/chat/stream", turn)).statusCode).toBe(401);
    expect((await post("/chat/stream", turn, 2)).statusCode).toBe(423);
    t.unlock(2);
    const res = await post("/chat/stream", turn, 2);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("Answer to hello");
    expect(JSON.parse(decodeURIComponent(String(res.headers["x-ai-turn"])))).toEqual({ sources: [], general: false, context: [], conversationId: null });
    expect((await post("/chat/stream", { ...turn, messages: [] }, 2)).statusCode).toBe(400);
    expect((await post("/stream", { task: "lessonNote", language: "en", facts: { dog: "Rex" } }, 2)).body).toMatch(/^Answer to/);

    // Saved, a streamed turn is kept once it's written.
    const saved = await post("/chat/stream", { ...turn, save: true }, 2);
    const { conversationId } = JSON.parse(decodeURIComponent(String(saved.headers["x-ai-turn"])));
    expect((await t.ai.queries.conversation(t.as(2, 1), { id: conversationId })).messages.map((m) => m.content)).toEqual(["hello", "Answer to hello"]);

    await t.ai.commands.saveSettings(t.as(1, 1), { enabled: false, allowCloud: false });
    expect((await post("/chat/stream", turn, 2)).statusCode).toBe(409);
  });
});

describe("kept conversations", () => {
  it("keeps a person's conversation turn by turn, privately, and lets them delete it", async () => {
    const { ai, as } = setup([fakeProvider((r) => `Re: ${r.messages.at(-1)!.content.split("\n").at(-1)}`)]);
    const first = await ai.commands.chat(as(2, 1), {
      language: "en",
      messages: [{ role: "user", content: "How do I teach recall?" }],
      context: ["client:4"],
      save: true,
    });
    expect(first.conversationId).toEqual(expect.any(Number));
    const id = first.conversationId!;
    await ai.commands.chat(as(2, 1), {
      language: "en",
      conversationId: id,
      messages: [
        { role: "user", content: "How do I teach recall?" },
        { role: "assistant", content: first.text },
        { role: "user", content: "Shorter." },
      ],
    });
    expect(await ai.queries.conversations(as(2, 1), {})).toMatchObject([{ id, title: "How do I teach recall?", prompt: "assistant", turns: 4 }]);
    const kept = await ai.queries.conversation(as(2, 1), { id });
    expect(kept.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "How do I teach recall?"],
      ["assistant", "Re: How do I teach recall?"],
      ["user", "Shorter."],
      ["assistant", "Re: Shorter."],
    ]);
    // The earlier answer keeps what it drew on.
    expect(kept.messages[1]!.reply).toMatchObject({ model: "fake", general: false });

    // Without save, nothing is kept; nobody else sees or continues it.
    await ai.commands.chat(as(2, 1), { language: "en", messages: [{ role: "user", content: "Just once" }] });
    expect(await ai.queries.conversations(as(2, 1), {})).toHaveLength(1);
    expect(await ai.queries.conversations(as(3, 1), {})).toEqual([]);
    await expect(ai.queries.conversation(as(3, 1), { id })).rejects.toThrow(/no such conversation/);
    await expect(ai.commands.chat(as(3, 1), { language: "en", conversationId: id, messages: [{ role: "user", content: "x" }] })).rejects.toThrow(
      /no such conversation/,
    );
    await expect(ai.queries.conversation(as(2, 2), { id })).rejects.toThrow(/no such conversation/);

    expect(await ai.commands.removeConversation(as(2, 1), { id })).toEqual({ ok: true });
    expect(await ai.queries.conversations(as(2, 1), {})).toEqual([]);
  });

  it("goes with the person, and with a client it was about", async () => {
    // biome-ignore lint: any contract
    let privacy!: ServerContext<any, any, any>["privacy"];
    const privacyCoordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });
    const t = createTestHost([createAiServer({ providers: [fakeProvider(() => "ok")], tasks }), privacyCoordinator], { authorize: authorize as never });
    const ai = t.host.client(aiContract);
    const ask = (user: number, context: string[]) =>
      ai.commands.chat(t.as(user, 1), { language: "en", messages: [{ role: "user", content: "About them" }], context, save: true });
    await ask(2, ["client:4"]);
    await ask(2, ["client:44"]);
    await ask(3, []);
    expect(await privacy.run("export", t.as(1), "user", 3)).toMatchObject([{ module: "ai", result: { aiConversations: [{ title: "About them" }] } }]);
    expect(await privacy.run("erase", t.as(1), "client", 4)).toEqual([{ module: "ai", result: { removed: 1 } }]);
    expect((await ai.queries.conversations(t.as(2, 1), {})).length).toBe(1);
    await privacy.run("erase", t.as(1), "user", 3);
    expect(await ai.queries.conversations(t.as(3, 1), {})).toEqual([]);
  });
});

describe("dictation", () => {
  it("turns speech into text over the socket, for the pages allowed, as the org allows", async () => {
    const heard: (string | undefined)[] = [];
    const t = createTestHost(
      [
        createAiServer({
          providers: [fakeProvider(() => "x")],
          tasks,
          speech: { transcriber: fakeTranscriber((audio, language) => (heard.push(language), `${audio.pcm16.length} bytes`)), origins: ["http://app.test"] },
        }),
      ],
      { authorize: authorize as never },
    );
    const ai = t.host.client(aiContract);
    const app = Fastify();
    await app.register(websocket);
    await app.register(t.host.routes, { prefix: "/m" });
    await app.ready(); // injectWS doesn't wait for the routes
    t.unlock(2);
    const open = (headers: Record<string, string> = {}) =>
      app.injectWS("/m/ai/dictate?language=cs", { headers: { origin: "http://app.test", "x-test-user": "2", "x-test-org": "1", ...headers } });
    expect((await ai.queries.status(t.as(2, 1), {})).speech).toEqual({ enabled: true, kind: "local", model: "fake" });

    // The client says when it speaks and sends its audio; the text comes back as the user's message.
    const ws = await open();
    const said = new Promise<string>((resolve) =>
      ws.on("message", (data: Buffer, binary: boolean) => {
        const text = data.toString();
        if (!binary && text.startsWith("Message ")) resolve((JSON.parse(text.slice(8)) as { content: string }).content);
      }),
    );
    ws.send("StartSpeaking");
    ws.send(Buffer.alloc(16000));
    ws.send("StopSpeaking");
    expect(await said).toBe("16000 bytes");
    expect(heard).toEqual(["cs"]);
    ws.terminate();
    // Usage is counted like any other use, without the text.
    const rows = t.sqlite.prepare("SELECT task, output_chars FROM ai_usage").all();
    expect(rows).toEqual([{ task: "dictation", output_chars: 11 }]);

    // Another site's page can't open it with someone's cookies; nor can anyone once the org switches it off.
    await expect(open({ origin: "http://evil.test" })).rejects.toThrow();
    await ai.commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, disabledTasks: ["dictation"] });
    expect((await ai.queries.status(t.as(2, 1), {})).speech?.enabled).toBe(false);
    await expect(open()).rejects.toThrow();
    await app.close();
  });
});

describe("model picker settings", () => {
  it("persists per-org text/speech choices, drafts use the choice, null resets to auto", async () => {
    let retargetedTo: string | null = null;
    const provider: Provider = {
      id: "router",
      kind: "local",
      model: "auto",
      generate: async () => ({ text: "auto text", provider: "router", model: "auto" }),
      withModel: (m) => {
        retargetedTo = m;
        return { ...provider, model: m, generate: async () => ({ text: "picked text", provider: "router", model: m }) };
      },
    };
    let speechRetargetedTo: string | null = null;
    const transcriber: Transcriber = {
      id: "speech",
      kind: "local",
      model: "auto",
      transcribe: async () => "ahoj",
      withModel: (m) => {
        speechRetargetedTo = m;
        return { ...transcriber, model: m };
      },
    };
    const t = createTestHost([createAiServer({ providers: [provider], tasks, speech: { transcriber } })], { authorize: authorize as never });
    const ai = t.host.client(aiContract);
    // Auto by default: the provider's own model, no retargeting.
    expect((await ai.queries.status(t.as(2, 1), {})).provider?.model).toBe("auto");
    expect((await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en" })).text).toBe("auto text");

    const saved = await ai.commands.saveSettings(t.as(1, 1), {
      enabled: true,
      allowCloud: false,
      textModel: "colibri/qwen3.6-colibri",
      speechModel: "whispercpp/ggml-large-v3-turbo-q5_0",
    });
    expect(saved).toMatchObject({ textModel: "colibri/qwen3.6-colibri", speechModel: "whispercpp/ggml-large-v3-turbo-q5_0" });
    expect((await ai.queries.settings(t.as(2, 1), {})).textModel).toBe("colibri/qwen3.6-colibri");
    expect((await ai.queries.status(t.as(2, 1), {})).provider?.model).toBe("colibri/qwen3.6-colibri");
    expect((await ai.queries.status(t.as(2, 1), {})).speech?.model).toBe("whispercpp/ggml-large-v3-turbo-q5_0");
    expect(speechRetargetedTo).toBe("whispercpp/ggml-large-v3-turbo-q5_0");

    const picked = await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en" });
    expect(picked.text).toBe("picked text");
    expect(picked.model).toBe("colibri/qwen3.6-colibri");
    expect(retargetedTo).toBe("colibri/qwen3.6-colibri");

    // Another org is unaffected; resetting to null goes back to auto.
    expect((await ai.queries.settings(t.as(2, 2), {})).textModel).toBeNull();
    await ai.commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, textModel: null, speechModel: null });
    expect((await ai.commands.draft(t.as(2, 1), { task: "lessonNote", language: "en" })).text).toBe("auto text");
  });

  it("ingests client telemetry spans and shows each user only their own (managers: their org's)", async () => {
    const t = createTestHost([createAiServer({ providers: [fakeProvider(() => "x")], tasks })], { authorize: authorize as never });
    const ai = t.host.client(aiContract);
    const app = Fastify();
    await app.register(websocket);
    await app.register(t.host.routes, { prefix: "/m" });
    await app.ready();
    t.unlock(2);
    const span = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      name: "dictate.local",
      startTimeUnixMs: 1000,
      endTimeUnixMs: 2500,
      status: "ok",
      attributes: { inferMs: 900 },
      events: [{ name: "utterance", timeUnixMs: 2000, attributes: { chars: 5 } }],
    };
    const res = await app.inject({
      method: "POST",
      url: "/m/ai/telemetry",
      headers: { "x-test-user": "2", "x-test-org": "1" },
      payload: { spans: [span, { nope: true }] },
    });
    expect(res.statusCode).toBe(204);
    const mine = await ai.queries.telemetry(t.as(2, 1), {});
    expect(mine.spans).toHaveLength(1);
    expect(mine.spans[0]).toMatchObject({ name: "dictate.local", attributes: { inferMs: 900, uid: 2, org: 1 } });
    expect((await ai.queries.telemetry(t.as(3, 1), {})).spans).toEqual([]);
    // The manager (user 1) sees the org's spans.
    expect((await ai.queries.telemetry(t.as(1, 1), {})).spans).toHaveLength(1);
    await app.close();
  });

  it("lists the configured providers as the picker's fallback models", async () => {
    const t = createTestHost([createAiServer({ providers: [fakeProvider(() => "x")], tasks, speech: { transcriber: fakeTranscriber(() => "ahoj") } })], {
      authorize: authorize as never,
    });
    const ai = t.host.client(aiContract);
    const { available } = await ai.queries.models(t.as(2, 1), {});
    expect(available).toEqual([
      { id: "fake/fake", provider: "fake", model: "fake", modalities: ["chat"], started: null },
      { id: "fake/fake", provider: "fake", model: "fake", modalities: ["audio"], started: null },
    ]);
  });
});
