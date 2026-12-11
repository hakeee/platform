import { defineCatalog } from "@hakeee/i18n";

/** The profile web part's UI text. Apps reword it with `createWebHost({ strings: { profile: { cs: { ... } } } })`. */
export const profileStrings = defineCatalog(
  "en",
  { language: "Language", saved: "Saved", failed: "Couldn't save your language. Try again." },
  { cs: { language: "Jazyk", saved: "Uloženo", failed: "Jazyk se nepodařilo uložit. Zkuste to znovu." } },
);
