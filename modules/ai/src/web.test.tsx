import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { fakeProvider, fakeTranscriber, type Provider } from "@hakeee/ai";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { contextQuery, knowledgeQuery, rankPassages } from "@hakeee/module-kit/knowledge";
import { createTestHost } from "@hakeee/testing";
import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { aiContract } from "./contract.js";
import { createAiServer } from "./server.js";
import { aiWeb } from "./web.js";

const tasks = { lessonNote: { id: "lesson-note", label: "Poznámka z lekce", system: "Write a short lesson note.", facts: ["dog"] } };

// An app's lesson note editor with the button beside it.
const lessonsContract = defineContract({ id: "lessons", version: 1, pages: { note: { path: "/lessons/note", params: z.object({}) } } });
const lessons = webModule({ contract: lessonsContract, requires: [aiContract] });
function NoteEditor() {
  const [text, setText] = useState("");
  return (
    <>
      <textarea aria-label="Poznámka" value={text} onChange={(e) => setText(e.target.value)} />
      <lessons.Component of={aiContract.components.DraftButton} task="lessonNote" facts={{ dog: "Rex" }} onDraft={setText} />
      <lessons.Component of={aiContract.components.DraftButton} task="notTheAppsTask" onDraft={setText} label="Jiná úloha" />
      {/* A note for an English-speaking client, written from a Czech page. */}
      <lessons.Component of={aiContract.components.DraftButton} task="lessonNote" language="en" onDraft={setText} label="Pro klienta" />
    </>
  );
}
const lessonsWeb = lessons.define({ pages: { note: NoteEditor } });

// Only user 1 manages AI.
const access = (caller: { userId: number }, action: string) => action !== "ai:manage" || caller.userId === 1;

afterEach(unmountWeb);

function setup(path: string, userId: number, providers: Provider[]) {
  const t = createTestHost([createAiServer({ providers, tasks })], {
    authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
  });
  t.sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Hana", 1);
  const ai = t.host.client(aiContract);
  const web = mountWeb(t, { serve: [aiContract], modules: [lessonsWeb, aiWeb], path, language: "cs", userId, access });
  return { ...t, ai, web };
}

const local = () => fakeProvider((r) => `Rex dnes pracoval skvěle. (${r.messages[1]!.content.split("\n")[1]})`);
const cloud = () => fakeProvider(() => "cloud text", { kind: "cloud" });
const text = () => document.body.textContent ?? "";
/** A provider that counts how it was asked: whole answers or streamed ones. */
const counted = (p: Provider) => {
  const calls = { generate: 0, stream: 0 };
  const provider: Provider = {
    ...p,
    generate: (r) => (calls.generate++, p.generate(r)),
    stream: (r) => (calls.stream++, p.stream!(r)),
  };
  return { calls, provider };
};

describe("AI settings page", () => {
  it("records consent before allowing cloud models, and withdraws it", async () => {
    const { ai, as } = setup("/ai", 1, [cloud()]);
    await until(() => expect(text()).toContain("Žádný model AI teď není k dispozici."));
    await click(byLabel("Povolit cloudové modely"));
    expect(text()).toContain("Souhlasíme, že pro psaní konceptů");
    await click(button("Uložit"));
    expect(text()).toContain("Pro povolení cloudových modelů zaškrtněte souhlas.");
    expect((await ai.queries.settings(as(1, 1), {})).allowCloud).toBe(false);

    await click(byLabel("Souhlasím jménem organizace"));
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("cloudová služba: text podkladů konceptu se do ní odesílá"));
    const settings = await ai.queries.settings(as(1, 1), {});
    expect(settings).toMatchObject({ allowCloud: true, consentBy: 1 });
    expect(settings.consentText).toContain("Souhlasíme, že pro psaní konceptů");
    await until(() => expect(text()).toMatch(/Souhlas dal\(a\) Hana dne .+:/));

    await click(byLabel("Povolit cloudové modely"));
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("Žádný model AI teď není k dispozici."));
    expect(await ai.queries.settings(as(1, 1), {})).toMatchObject({ allowCloud: false, consentBy: null });
  });

  it("switches AI off and shows usage without text", async () => {
    const { ai, as, web } = setup("/ai", 1, [local()]);
    await ai.commands.draft(as(2, 1), { task: "lessonNote", language: "cs", facts: { dog: "Rex" } });
    web.remount();
    await until(() => expect(text()).toContain("na vlastním serveru organizace"));
    await until(() => expect(document.querySelector("table")?.textContent).toContain("lesson-note"));
    expect(document.querySelector("table")!.textContent).not.toContain("Rex");

    await click(byLabel("Psaní s AI zapnuto"));
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("Psaní s AI je pro tuto organizaci vypnuté."));
  });

  it("shows other people only what AI does here", async () => {
    setup("/ai", 2, [local()]);
    await until(() => expect(text()).toContain("Co píše: Poznámka z lekce."));
    expect(text()).not.toContain("Nastavení");
    expect(text()).not.toContain("Použití za posledních 30 dní");
  });
});

describe("DraftButton", () => {
  it("puts a draft into the editor in the user's language and says which model wrote it", async () => {
    setup("/lessons/note", 2, [local()]);
    await click(await until(() => button("Napsat koncept s AI")));
    await until(() => expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Rex dnes pracoval skvěle. (- dog: Rex)"));
    expect(text()).toContain("před uložením ho zkontrolujte");
    // A task the app doesn't have gets no button.
    expect(text()).not.toContain("Jiná úloha");
  });

  it("writes in the language it's given rather than the page's", async () => {
    setup("/lessons/note", 2, [fakeProvider((r) => r.messages[1]!.content.split("\n").find((l) => l.startsWith("Write in")) ?? "")]);
    await click(await until(() => button("Pro klienta")));
    await until(() => expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Write in English."));
  });

  it("streams the draft from the module's route", async () => {
    const { calls, provider } = counted(local());
    setup("/lessons/note", 2, [provider]);
    await click(await until(() => button("Napsat koncept s AI")));
    await until(() => expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Rex dnes pracoval skvěle. (- dog: Rex)"));
    expect(calls).toEqual({ generate: 0, stream: 1 });
    expect(text()).toContain("fake");
  });

  it("is absent while AI is off or only a cloud model without consent exists", async () => {
    const { ai, as, web } = setup("/lessons/note", 2, [cloud()]);
    await until(() => expect(document.querySelector("textarea")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(text()).not.toContain("Napsat koncept s AI");
    await ai.commands.saveSettings(as(1, 1), { enabled: false, allowCloud: false });
    web.remount();
    await new Promise((r) => setTimeout(r, 50));
    expect(text()).not.toContain("Napsat koncept s AI");
  });

  it("goes when the org switches its use off, and says when the client hasn't agreed", async () => {
    // A page drafting about two clients: Anna agreed, Ben wasn't asked.
    const aboutContract = defineContract({ id: "about", version: 1, pages: { page: { path: "/about", params: z.object({}) } } });
    const aboutMod = webModule({ contract: aboutContract, requires: [aiContract] });
    const aboutWeb = aboutMod.define({
      pages: {
        page: () => (
          <>
            <aboutMod.Component of={aiContract.components.DraftButton} task="lessonNote" about={["client:4"]} onDraft={() => undefined} label="Anna" />
            <aboutMod.Component of={aiContract.components.DraftButton} task="lessonNote" about={["client:5"]} onDraft={() => undefined} label="Ben" />
          </>
        ),
      },
    });
    const t = createTestHost(
      [
        createAiServer({
          providers: [local()],
          tasks,
          consent: { types: ["client"], of: (_call, refs) => Object.fromEntries(refs.map((r) => [r, r === "client:4" ? true : null])) },
        }),
      ],
      { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never },
    );
    const web = mountWeb(t, { serve: [aiContract], modules: [aboutWeb, aiWeb], path: "/about", language: "en", userId: 2, access });
    const anna = await until(() => button("Anna"));
    expect(anna.disabled).toBe(false);
    const ben = await until(() => button("Ben · Not agreed to AI: their details can't be used"));
    expect(ben.disabled).toBe(true);
    // Switched off on the settings page: the use disappears.
    web.actAs(1);
    web.open("/ai");
    web.remount();
    await click(await until(() => byLabel("Poznámka z lekce")));
    await click(button("Save"));
    await until(() => expect(text()).toContain("Saved."));
    web.actAs(2);
    web.open("/about");
    web.remount();
    await new Promise((r) => setTimeout(r, 50));
    expect(text()).not.toContain("Anna");
  });

  it("offers dictation only with a speech model, and while the org has it on", async () => {
    const dictateContract = defineContract({ id: "dictate", version: 1, pages: { page: { path: "/dictate", params: z.object({}) } } });
    const dictateMod = webModule({ contract: dictateContract, requires: [aiContract] });
    const dictateWeb = dictateMod.define({ pages: { page: () => <dictateMod.Component of={aiContract.components.DictateButton} onText={() => undefined} /> } });
    const build = (speech: boolean) =>
      createTestHost([createAiServer({ providers: [local()], tasks, ...(speech ? { speech: { transcriber: fakeTranscriber(() => "") } } : {}) })], {
        authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
      });
    const none = build(false);
    mountWeb(none, { serve: [aiContract], modules: [dictateWeb, aiWeb], path: "/dictate", language: "en", userId: 2, access });
    await new Promise((r) => setTimeout(r, 50));
    expect(text()).not.toContain("Dictate");
    unmountWeb();
    const t = build(true);
    const web = mountWeb(t, { serve: [aiContract], modules: [dictateWeb, aiWeb], path: "/dictate", language: "en", userId: 2, access });
    expect((await until(() => button("🎙 Dictate"))).getAttribute("aria-pressed")).toBe("false");
    await t.host.client(aiContract).commands.saveSettings(t.as(1, 1), { enabled: true, allowCloud: false, disabledTasks: ["dictation"] });
    web.remount();
    await new Promise((r) => setTimeout(r, 50));
    expect(text()).not.toContain("Dictate");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [aiWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});

// A knowledge source with a page per record, to link answers to.
const docsContract = defineContract({
  id: "docs",
  version: 1,
  queries: { knowledge: knowledgeQuery },
  pages: { page: { path: "/docs/:id", params: z.object({ id: z.coerce.number() }) } },
});
const PAGES = [
  { ref: "doc:1", title: "Přivolání", heading: "Na dlouhé šňůře", text: "Odměňte každý návrat pamlskem." },
  { ref: "doc:2", title: "Ceník", heading: null, text: "Lekce stojí 450 Kč." },
];
const docsServer = defineServerModule({
  contract: docsContract,
  implement: () => ({
    queries: {
      knowledge: (_call, { query, limit }) =>
        rankPassages(query, PAGES, limit).map((p) => ({ ...p, link: { module: "docs", page: "page", params: { id: Number(p.ref.slice(4)) } } })),
    },
  }),
});
const docs = webModule({ contract: docsContract });
const docsWeb = docs.define({ pages: { page: ({ params }: PageProps<typeof docsContract.pages.page>) => <h1>Stránka {params.id}</h1> } });

// An app's help page with the knowledge box on it.
const helpContract = defineContract({ id: "help", version: 1, pages: { ask: { path: "/help", params: z.object({}) } } });
const help = webModule({ contract: helpContract, requires: [aiContract] });
const helpWeb = help.define({ pages: { ask: () => <help.Component of={aiContract.components.AskKnowledge} /> } });

describe("knowledge", () => {
  function setupKnowledge(path: string) {
    const t = createTestHost(
      [docsServer, createAiServer({ providers: [fakeProvider(() => "Na šňůře **odměňte** každý návrat [1].")], tasks, knowledge: [docsContract] })],
      {
        authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
      },
    );
    return mountWeb(t, { serve: [aiContract, docsContract], modules: [lessonsWeb, aiWeb, docsWeb, helpWeb], path, language: "cs", userId: 2, access });
  }

  it("answers a question from the pages, citing and linking them", async () => {
    const { history } = setupKnowledge("/help");
    await type(await until(() => byLabel("Otázka")), "Jak učíme přivolání na šňůře?");
    await submit(byLabel("Otázka"));
    await until(() => expect(document.querySelector("[data-answer]")?.textContent).toContain("Na šňůře odměňte každý návrat"));
    expect(document.querySelector("[data-answer] strong")!.textContent).toBe("odměňte");
    const cite = document.querySelector<HTMLAnchorElement>("[data-answer] sup a")!;
    expect(cite.textContent).toBe("[1]");
    expect(cite.getAttribute("href")).toBe("/docs/1");
    expect(document.querySelector("[data-sources]")!.textContent).toContain("Přivolání — Na dlouhé šňůře");
    expect(document.querySelector("[data-sources]")!.textContent).not.toContain("Ceník");

    // Nothing in the pages: the AI's general knowledge, marked as such.
    await type(byLabel("Otázka"), "Kde se parkuje?");
    await submit(byLabel("Otázka"));
    await until(() => expect(document.querySelector("[data-general]")?.textContent).toContain("Ve vašich stránkách to není"));
    expect(document.querySelector("[data-answer] [data-sources]")).toBeNull();

    // Back to an answer, and from its sources to the page.
    await type(byLabel("Otázka"), "přivolání");
    await submit(byLabel("Otázka"));
    await click(await until(() => document.querySelector<HTMLAnchorElement>("[data-source] a")!));
    expect(history.entries.at(-1)).toBe("/docs/1");
    await until(() => expect(text()).toContain("Stránka 1"));
  });

  it("says which pages a draft drew on", async () => {
    const DraftFromKnowledge = () => {
      const [value, setValue] = useState("");
      return (
        <>
          <textarea aria-label="Poznámka" value={value} readOnly />
          <lessons.Component of={aiContract.components.DraftButton} task="lessonNote" knowledge={{ query: "přivolání" }} onDraft={setValue} />
        </>
      );
    };
    const t = createTestHost([docsServer, createAiServer({ providers: [fakeProvider(() => "Koncept.")], tasks, knowledge: [docsContract] })]);
    const web = webModule({ contract: lessonsContract, requires: [aiContract] }).define({ pages: { note: DraftFromKnowledge } });
    mountWeb(t, { serve: [aiContract, docsContract], modules: [web, aiWeb, docsWeb], path: "/lessons/note", language: "cs", userId: 2 });
    await click(await until(() => button("Napsat koncept s AI")));
    await until(() => expect(document.querySelector("[data-sources]")?.textContent).toContain("Podle: Přivolání — Na dlouhé šňůře"));
  });
});

// A context source: the app's clients.
const clientsContract = defineContract({ id: "clients", version: 1, queries: { context: contextQuery } });
const CLIENTS = [
  { id: 4, name: "Anna Malá", dog: "Rex" },
  { id: 7, name: "Petr Novák", dog: "Bára" },
];
const clientsServer = defineServerModule({
  contract: clientsContract,
  implement: () => ({
    queries: {
      context: (_call, { refs, query }) =>
        CLIENTS.filter((c) => (refs ? refs.includes(`client:${c.id}`) : c.name.toLowerCase().includes((query ?? "").toLowerCase()))).map((c) => ({
          ref: `client:${c.id}`,
          title: `Klient ${c.name}`,
          facts: { pes: c.dog },
          text: "",
          link: null,
        })),
    },
  }),
});

describe("assistant", () => {
  function setupAssistant(path: string, userId = 2, reply: (system: string, last: string) => string = (_s, last) => `Odpověď na: ${last}`) {
    const seen: string[] = [];
    const { calls, provider } = counted(fakeProvider((r) => (seen.push(r.messages[0]!.content), reply(r.messages[0]!.content, r.messages.at(-1)!.content))));
    const t = createTestHost(
      [docsServer, clientsServer, createAiServer({ providers: [provider], tasks, knowledge: [docsContract], context: [clientsContract] })],
      {
        authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
      },
    );
    const used: string[] = [];
    const ClientPage = () => <help.Component of={aiContract.components.Assistant} context={["client:4"]} onUse={(text) => used.push(text)} />;
    const page = help.define({ pages: { ask: ClientPage } });
    const web = mountWeb(t, { serve: [aiContract, docsContract, clientsContract], modules: [aiWeb, docsWeb, page], path, language: "cs", userId, access });
    return { ...t, web, seen, used, calls, ai: t.host.client(aiContract) };
  }
  const replies = () => [...document.querySelectorAll("[data-reply]")];

  it("talks about the attached client, then refines and uses the answer", async () => {
    const { seen, used, calls } = setupAssistant("/help");
    await until(() => expect(document.querySelector("[data-context='client:4']")?.textContent).toContain("Klient Anna Malá"));
    // Another client, found by name.
    await type(byLabel("Přidat klienta nebo záznam…"), "petr");
    const option = await until(() => {
      const found = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent?.includes("Petr Novák"));
      if (!found) throw new Error("no option yet");
      return found;
    });
    await click(option);
    await until(() => expect(document.querySelector("[data-context='client:7']")).not.toBeNull());
    await click(byLabel("Odebrat Klient Petr Novák"));
    expect(document.querySelector("[data-context='client:7']")).toBeNull();

    await type(byLabel("Zpráva"), "Napiš shrnutí lekce.");
    await submit(byLabel("Zpráva"));
    await until(() => expect(replies()[0]?.textContent).toContain("Odpověď na: Napiš shrnutí lekce."));
    expect(seen[0]).toContain("## Klient Anna Malá\n- pes: Rex");
    expect(seen[0]).not.toContain("Petr");

    await click(button("Kratší"));
    await until(() => expect(replies()).toHaveLength(2));
    expect(replies()[1]!.textContent).toContain("Odpověď na: Zkrať to.");
    // Refining is offered under the last answer only.
    expect(replies()[0]!.textContent).not.toContain("Kratší");
    await click(replies()[1]!.querySelector<HTMLButtonElement>("button")!);
    expect(used).toEqual(["Odpověď na: Zkrať to."]);

    await click(button("Nová konverzace"));
    expect(replies()).toHaveLength(0);
    // Both answers were streamed from the module's route, with the records they were about.
    expect(calls).toEqual({ generate: 0, stream: 2 });
  });

  it("keeps the conversation, reopens it later and carries on, and deletes it", async () => {
    const { ai, as, web } = setupAssistant("/help");
    await type(await until(() => byLabel("Zpráva")), "Plán na sobotu?");
    await submit(byLabel("Zpráva"));
    await until(() => expect(replies()[0]?.textContent).toContain("Odpověď na: Plán na sobotu?"));
    expect(text()).toContain("Uložená jen pro vás");
    const [kept] = await ai.queries.conversations(as(2, 1), {});
    expect(kept).toMatchObject({ title: "Plán na sobotu?", turns: 2 });

    // Later, in a fresh page: pick it and carry on.
    web.remount();
    const earlier = await until(() => byLabel<HTMLSelectElement>("Předchozí konverzace…"));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(earlier, String(kept!.id));
      earlier.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(replies()[0]?.textContent).toContain("Odpověď na: Plán na sobotu?"));
    expect(document.querySelector("[data-context='client:4']")).not.toBeNull();
    await click(button("Kratší"));
    await until(() => expect(replies()).toHaveLength(2));
    expect((await ai.queries.conversation(as(2, 1), { id: kept!.id })).messages).toHaveLength(4);
    expect(await ai.queries.conversations(as(2, 1), {})).toHaveLength(1);

    await click(button("Smazat tuto konverzaci"));
    await until(() => expect(replies()).toHaveLength(0));
    expect(await ai.queries.conversations(as(2, 1), {})).toEqual([]);
  });

  it("starts with a prompt someone wrote, from the prompts page", async () => {
    const { web, seen, ai, as } = setupAssistant("/ai/prompts");
    await click(await until(() => button("Nové pokyny")));
    await type(byLabel("Název"), "Odpověď klientovi");
    await type(byLabel("Pokyny"), "Piš krátké odpovědi klientům.");
    // Only managers share prompts with the org: user 2 doesn't get to choose.
    expect(document.querySelector("input[type=radio]")).toBeNull();
    await click(button("Uložit"));
    await until(() => expect(document.querySelector("[aria-label='Moje']")?.textContent).toContain("Odpověď klientovi"));
    const [mine] = (await ai.queries.prompts(as(2, 1), { language: "cs" })).filter((p) => p.scope === "mine");

    web.history.push("/help");
    const picker = await until(() => byLabel<HTMLSelectElement>("Pokyny"));
    await until(() => expect([...picker.options].map((o) => o.textContent)).toContain("Odpověď klientovi"));
    picker.value = mine!.key;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await type(byLabel("Zpráva"), "Ahoj");
    await submit(byLabel("Zpráva"));
    await until(() => expect(replies()).toHaveLength(1));
    expect(seen[0]).toMatch(/^Piš krátké odpovědi klientům\./);
  });
});
