/**
 * Translations for apps and shared modules: typed message catalogs, fields
 * that hold text in several languages, and locale formatting through Intl.
 * Languages are data (a list the app picks), never a union baked into code,
 * so adding a third language means adding its catalog, not changing types.
 */

export type Vars = Readonly<Record<string, string | number>>;

/** A message: plain text with `{name}` placeholders, or plural forms picked by `Intl.PluralRules`. */
export type Message = string | PluralMessage;
export interface PluralMessage {
  readonly other: string;
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
}

export type Messages = Readonly<Record<string, Message>>;

/**
 * A catalog: the base language's messages define the keys; every other
 * language must provide the same keys (checked by the type and by
 * `missingKeys`, so a test can fail on a forgotten translation).
 */
export interface Catalog<M extends Messages = Messages, L extends string = string> {
  readonly base: L;
  readonly languages: readonly L[];
  readonly messages: { readonly [K in L]: { readonly [P in keyof M]: Message } };
}

export function defineCatalog<const B extends string, const M extends Messages, const O extends string = never>(
  base: B,
  messages: M,
  translations: { readonly [K in O]: { readonly [P in keyof M]: Message } } = {} as never,
): Catalog<M, B | O> {
  const all = { ...translations, [base]: messages } as Catalog<M, B | O>["messages"];
  return { base, languages: [base, ...(Object.keys(translations) as O[])], messages: all };
}

/** Keys a language lacks compared with the base, per language (empty object = complete). */
export function missingKeys(catalog: Catalog): Record<string, string[]> {
  const keys = Object.keys(catalog.messages[catalog.base] ?? {});
  const out: Record<string, string[]> = {};
  for (const lang of catalog.languages) {
    const have = catalog.messages[lang] ?? {};
    const missing = keys.filter((k) => !Object.hasOwn(have, k));
    if (missing.length) out[lang] = missing;
  }
  return out;
}

/** `{name}` → value. Unknown placeholders stay as typed, so a typo shows instead of vanishing. */
export function interpolate(text: string, vars: Vars = {}): string {
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(vars, key) ? String(vars[key]) : whole));
}

export type Translate<M extends Messages> = {
  (key: keyof M & string, vars?: Vars): string;
  /** Plural messages: picks the form for `count` and passes it as `{count}`. */
  plural(key: keyof M & string, count: number, vars?: Vars): string;
  readonly language: string;
};

/**
 * A translator for one language. Falls back through `fallbacks` and then the
 * catalog's base language, and finally to the key itself, so a missing
 * translation is visible but never crashes a page.
 */
export function createTranslator<M extends Messages, L extends string>(
  catalog: Catalog<M, L>,
  language: string,
  fallbacks: readonly string[] = [],
): Translate<M> {
  const chain = [language, ...fallbacks, catalog.base].filter((l, i, a) => a.indexOf(l) === i) as L[];
  const lookup = (key: string): Message | undefined => {
    for (const lang of chain) {
      const m = catalog.messages[lang] as Record<string, Message> | undefined;
      if (m && Object.hasOwn(m, key)) return m[key];
    }
    return undefined;
  };
  const rules = new Intl.PluralRules(language);
  const t = ((key: string, vars?: Vars) => {
    const m = lookup(key);
    if (m === undefined) return key;
    return interpolate(typeof m === "string" ? m : m.other, vars);
  }) as Translate<M>;
  t.plural = (key, count, vars) => {
    const m = lookup(key);
    if (m === undefined) return key;
    const all = { ...vars, count };
    if (typeof m === "string") return interpolate(m, all);
    const form = count === 0 && m.zero !== undefined ? "zero" : rules.select(count);
    return interpolate(m[form as keyof PluralMessage] ?? m.other, all);
  };
  Object.defineProperty(t, "language", { value: language });
  return t;
}

// --- Text typed by people, in several languages ------------------------------

/** Text in several languages, e.g. `{ cs: "Začátečníci", en: "Beginners" }`. Missing languages fall back. */
export type Translated = Readonly<Record<string, string>>;

/** The best text for `language`: that language, the fallbacks in order, then any non-empty one. */
export function pick(text: Translated | null | undefined, language: string, fallbacks: readonly string[] = []): string {
  if (!text) return "";
  for (const lang of [language, ...fallbacks]) {
    const v = text[lang]?.trim();
    if (v) return v;
  }
  return (
    Object.values(text)
      .find((v) => v.trim())
      ?.trim() ?? ""
  );
}

/** Which of `languages` a translated text still lacks (for an editor's "missing English" hint). */
export const untranslated = (text: Translated, languages: readonly string[]) => languages.filter((l) => !text[l]?.trim());

/**
 * A Standard Schema compatible validator for translated text, without
 * depending on a schema library: build your zod schema with
 * `z.record(z.enum(langs), z.string().max(max))` and check it with
 * `translatedProblem` in a refinement.
 */
export function translatedProblem(text: Translated, languages: readonly string[], { max = 10_000, required = true } = {}): string | null {
  for (const key of Object.keys(text)) if (!languages.includes(key)) return `unknown language "${key}"`;
  for (const v of Object.values(text)) if (v.length > max) return `longer than ${max} characters`;
  if (required && !Object.values(text).some((v) => v.trim())) return "needs text in at least one language";
  return null;
}

// --- Languages as data -------------------------------------------------------

export interface LanguageInfo {
  readonly code: string;
  /** The language's own name ("Čeština"), for pickers. */
  readonly name: string;
  /** A flag or short badge for compact UI ("CZ"). Not a statement about countries. */
  readonly badge: string;
}

const KNOWN: Readonly<Record<string, Omit<LanguageInfo, "code">>> = {
  cs: { name: "Čeština", badge: "CZ" },
  en: { name: "English", badge: "EN" },
  sk: { name: "Slovenčina", badge: "SK" },
  sv: { name: "Svenska", badge: "SV" },
  de: { name: "Deutsch", badge: "DE" },
  pl: { name: "Polski", badge: "PL" },
};

/** Info for each code; unknown codes get their name from `Intl.DisplayNames`. */
export function languages(codes: readonly string[]): LanguageInfo[] {
  return codes.map((code) => {
    const known = KNOWN[code];
    if (known) return { code, ...known };
    let name = code;
    try {
      name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
    } catch {
      // not a valid tag: keep the code
    }
    return { code, name, badge: code.toUpperCase() };
  });
}

/** The first of `supported` the user accepts (an Accept-Language header or `navigator.languages`), else the first supported. */
export function negotiate(accepted: string | readonly string[] | null | undefined, supported: readonly string[]): string {
  const list = typeof accepted === "string" ? accepted.split(",").map((p) => p.split(";")[0]!.trim()) : (accepted ?? []);
  for (const tag of list) {
    const lower = tag.toLowerCase();
    const exact = supported.find((s) => s.toLowerCase() === lower);
    if (exact) return exact;
    const base = supported.find((s) => s.toLowerCase() === lower.split("-")[0]);
    if (base) return base;
  }
  return supported[0] ?? "en";
}

// --- Formatting --------------------------------------------------------------

/** Locale tags for the language codes apps use (formatting needs a region for currency and dates). */
const LOCALES: Readonly<Record<string, string>> = { cs: "cs-CZ", en: "en-GB", sk: "sk-SK", sv: "sv-SE", de: "de-DE", pl: "pl-PL" };
export const localeOf = (language: string) => LOCALES[language] ?? language;

export function formatMoney(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(localeOf(language), { style: "currency", currency, minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(
    amount,
  );
}

export function formatNumber(value: number, language: string, options: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat(localeOf(language), options).format(value);
}

/** An ISO date (`2026-11-30`) as the language writes it. Dates are calendar days: no time zone shifts. */
export function formatDate(iso: string, language: string, style: "short" | "medium" | "long" = "medium"): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat(localeOf(language), { dateStyle: style, timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** An instant in the given time zone, as the language writes date and time. */
export function formatDateTime(instant: string | number | Date, language: string, timeZone: string): string {
  return new Intl.DateTimeFormat(localeOf(language), { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(instant));
}

/** The time zone of the device this runs on (a browser: the person's own), for `formatDateTime`. */
export const deviceTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Weekday names, Monday first (index 0 = Monday). */
export function weekdayNames(language: string, width: "long" | "short" = "long"): string[] {
  const f = new Intl.DateTimeFormat(localeOf(language), { weekday: width, timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))));
}
