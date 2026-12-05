import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { fakeProvider, type Provider } from "@hakeee/ai";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { knowledgeQuery, rankPassages } from "@hakeee/module-kit/knowledge";
import { createTestHost } from "@hakeee/testing";
import { useState } from "react";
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
    </>
  );
}
const lessonsWeb = lessons.define({ pages: { note: NoteEditor } });

// Only user 1 manages AI.
const access = (caller: { userId: number }, action: string) => action !== "ai:manage" || caller.userId === 1;

afterEach(unmountWeb);

function setup(path: string, userId: number, providers: Provider[]) {
  const t = createTestHost([createAiServer({ providers, tasks })], { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never });
  t.sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Hana", 1);
  const ai = t.host.client(aiContract);
  const web = mountWeb(t, { serve: [aiContract], modules: [lessonsWeb, aiWeb], path, language: "cs", userId, access });
  return { ...t, ai, web };
}

const local = () => fakeProvider((r) => `Rex dnes pracoval skvěle. (${r.messages[1]!.content.split("\n")[1]})`);
const cloud = () => fakeProvider(() => "cloud text", { kind: "cloud" });
const text = () => document.body.textContent ?? "";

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
    queries: { knowledge: (_call, { query, limit }) => rankPassages(query, PAGES, limit).map((p) => ({ ...p, link: { module: "docs", page: "page", params: { id: Number(p.ref.slice(4)) } } })) },
  }),
});
const docs = webModule({ contract: docsContract });
const docsWeb = docs.define({ pages: { page: ({ params }: PageProps<typeof docsContract.pages.page>) => <h1>Stránka {params.id}</h1> } });

describe("knowledge", () => {
  function setupKnowledge(path: string) {
    const t = createTestHost([docsServer, createAiServer({ providers: [fakeProvider(() => "Na šňůře **odměňte** každý návrat [1].")], tasks, knowledge: [docsContract] })], {
      authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
    });
    return mountWeb(t, { serve: [aiContract, docsContract], modules: [lessonsWeb, aiWeb, docsWeb], path, language: "cs", userId: 2, access });
  }

  it("answers a question from the pages, citing and linking them", async () => {
    const { history } = setupKnowledge("/ai/ask");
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
