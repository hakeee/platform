import { defineCatalog } from "@hakeee/i18n";

/** The search web part's UI text. Apps reword it with `createWebHost({ strings: { search: { en: { ... } } } })`. */
export const searchStrings = defineCatalog(
  "en",
  {
    button: "Search…",
    title: "Search",
    placeholder: "Pages and records…",
    pages: "Pages",
    records: "Records",
    nothing: "Nothing found.",
    searching: "Searching…",
    hint: "↑ ↓ to choose, Enter to open, Esc to close",
    noPage: "no page of its own",
  },
  {
    cs: {
      button: "Hledat…",
      title: "Hledat",
      placeholder: "Stránky a záznamy…",
      pages: "Stránky",
      records: "Záznamy",
      nothing: "Nic nenalezeno.",
      searching: "Hledám…",
      hint: "↑ ↓ výběr, Enter otevře, Esc zavře",
      noPage: "nemá vlastní stránku",
    },
  },
);
