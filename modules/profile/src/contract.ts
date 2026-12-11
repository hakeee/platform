import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";

const language = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/);

export const profileDto = z.object({
  /** The language the person chose; null until they do (the app's default applies). */
  language: language.nullable(),
  /** The app's languages, its default first (`createProfileServer({ languages })`). */
  languages: z.array(z.string()),
});
export type Profile = z.infer<typeof profileDto>;

/** Props of the language picker, for a settings page. */
export interface LanguagePickerProps {
  /** The label; default "Language". */
  label?: string;
  /** Called after a change is saved, with the new language (the app switches its `LanguageProvider`). */
  onChange?: (language: string) => void;
}

/**
 * Each person's own settings, the same in every org: their language for the app's screens and for what the
 * server writes to them (notifications, emails). Other modules and the app ask `languages` for the people
 * they write to; push does through `createPushServer({ languageOf })`.
 */
export const profileContract = defineContract({
  id: "profile",
  version: 1,
  queries: {
    /** The caller's settings. */
    mine: { input: z.object({}), output: profileDto, vault: false },
    /** People's languages (the app's default for those who didn't choose), for writing to them. */
    languages: {
      input: z.object({ userIds: z.array(z.number()).max(1000) }),
      output: z.array(z.object({ userId: z.number(), language: z.string() })),
      vault: false,
      serverOnly: true,
    },
  },
  commands: {
    /** The caller's language; null goes back to the app's default. One of the app's languages. */
    save: { input: z.object({ language: language.nullable() }), output: profileDto, vault: false },
  },
  components: {
    /** A select of the app's languages that saves the caller's choice. */
    LanguagePicker: component<LanguagePickerProps>(),
  },
  events: {
    /** The caller changed their settings (their other tabs and devices follow). */
    changed: { payload: z.object({}), live: true, invalidates: ["mine"] },
  },
});
