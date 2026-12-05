import { defineCatalog } from "@hakeee/i18n";
import { LanguageProvider } from "@hakeee/i18n/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../contract.js";
import { ModuleCompositionError } from "../resolve.js";
import { ModuleHostProvider, RouterOutlet, createWebHost, memoryHistory, useNav, webModule } from "./index.js";

const notesContract = defineContract({
  id: "notes",
  version: 1,
  pages: { list: { path: "/notes", params: z.object({}) } },
});

const strings = defineCatalog(
  "en",
  { nav: "Notes", empty: "No notes yet", count: { one: "{count} note", other: "{count} notes" } },
  { cs: { nav: "Poznámky", empty: "Zatím žádné poznámky", count: { one: "{count} poznámka", few: "{count} poznámky", other: "{count} poznámek" } } },
);

const mod = webModule({ contract: notesContract, strings });

function NotesPage() {
  const t = mod.useT();
  // @ts-expect-error: keys are checked against the module's catalog
  t("missing");
  return <p>{`${t("empty")} / ${t.plural("count", 3)}`}</p>;
}
const notesWeb = mod.define({ pages: { list: NotesPage }, nav: [{ label: (t) => t("nav"), to: notesContract.pages.list }] });

function Nav() {
  return (
    <nav>
      {useNav()
        .map((item) => item.label)
        .join(",")}
    </nav>
  );
}

function render(host: ReturnType<typeof createWebHost>, language: string) {
  return renderToString(
    <LanguageProvider language={language}>
      <ModuleHostProvider host={host}>
        <Nav />
        <RouterOutlet />
      </ModuleHostProvider>
    </LanguageProvider>,
  );
}

const hostWith = (options: Partial<Parameters<typeof createWebHost>[0]> = {}) =>
  createWebHost({ modules: [notesWeb], baseUrl: "http://x/m", history: memoryHistory("/notes"), ...options });

describe("module strings", () => {
  it("translates a module's pages and nav labels into the current language", () => {
    const host = hostWith();
    expect(render(host, "cs")).toContain("Poznámky</nav><p>Zatím žádné poznámky / 3 poznámky</p>");
    expect(render(host, "en")).toContain("Notes</nav><p>No notes yet / 3 notes</p>");
    // A language the module lacks falls back to its base language.
    expect(render(host, "de")).toContain("Notes</nav><p>No notes yet");
    // host.nav keeps the base-language text for code outside React.
    expect(host.nav.map((n) => n.label)).toEqual(["Notes"]);
  });

  it("lets the app reword strings and add a language", () => {
    const host = hostWith({ strings: { notes: { cs: { nav: "Poznámky k lekcím" }, sv: { nav: "Anteckningar", empty: "Inga anteckningar" } } } });
    expect(render(host, "cs")).toContain("Poznámky k lekcím</nav><p>Zatím žádné poznámky");
    expect(render(host, "sv")).toContain("Anteckningar</nav><p>Inga anteckningar / 3 notes</p>");
    expect(host.strings("notes")?.languages).toEqual(["cs", "en", "sv"]);
    expect(host.missingStrings(["cs", "en", "sv"])).toEqual({ notes: { sv: ["count"] } });
  });

  it("refuses overrides for unknown modules and keys at startup", () => {
    expect(() => hostWith({ strings: { journal: { cs: { nav: "Deník" } } } })).toThrow(ModuleCompositionError);
    expect(() => hostWith({ strings: { notes: { cs: { title: "Poznámky" } } } })).toThrow(/unknown keys title/);
    const plain = webModule({ id: "plain" }).define({});
    expect(() => createWebHost({ modules: [plain], baseUrl: "http://x/m", history: memoryHistory("/"), strings: { plain: { en: {} } } })).toThrow(
      /no strings catalog/,
    );
  });

  it("works without a language provider, in the catalog's base language", () => {
    const html = renderToString(
      <ModuleHostProvider host={hostWith()}>
        <Nav />
        <NotesPage />
      </ModuleHostProvider>,
    );
    expect(html).toContain("Notes</nav><p>No notes yet");
  });
});
