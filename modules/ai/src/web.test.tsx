import { button, byLabel, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { fakeProvider, type Provider } from "@hakeee/ai";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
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
