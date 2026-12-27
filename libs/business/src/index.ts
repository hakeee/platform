/**
 * Business arithmetic that isn't tied to one country: money in minor units,
 * VAT totals, IBAN, document numbering, and a registry of country profiles
 * (`./cz`, `./sk`, `./se`, `./eu`) for what differs: VAT rates, company ids,
 * domestic bank accounts and payment QR codes.
 *
 * Rates and rules are data with dates, never constants, so a change in law
 * adds a row and old documents keep the rules they were made under.
 * Verify country data with an accountant before relying on it.
 */

// --- Money ------------------------------------------------------------------

/** Amounts travel as major units with up to two decimals (JSON-friendly) and are summed in minor units. */
export const toMinor = (major: number) => Math.round(major * 100);
export const toMajor = (minor: number) => minor / 100;

export interface Line {
  quantity: number;
  /** Without VAT. */
  unitPrice: number;
  /** Percent, e.g. 21. */
  vatRate: number;
  /**
   * The price with VAT, for a price set with VAT included (what the customer was told). The line's VAT is then worked out
   * from it downwards, so the total is exactly that; `unitPrice` only shows the price without VAT. Worked out upwards
   * from `unitPrice` instead, some totals are a haléř off and some can't be reached at all (100.00 at 21 %).
   */
  unitPriceWithVat?: number;
}

export interface Totals {
  base: number;
  vat: number;
  total: number;
  /** Base and VAT per rate, as an invoice's recap shows them. Empty when the seller isn't a VAT payer. */
  byRate: { rate: number; base: number; vat: number }[];
}

const net = (l: Pick<Line, "quantity" | "unitPrice">) => Math.round(l.quantity * toMinor(l.unitPrice));
const gross = (l: Line) => Math.round(l.quantity * toMinor(l.unitPriceWithVat ?? 0));
const priceIncludesVat = (l: Line) => l.unitPriceWithVat !== undefined;
/** The VAT inside an amount that includes it (minor units). */
const vatInside = (grossMinor: number, rate: number) => Math.round((grossMinor * rate) / (100 + rate));

/** A line's amount without VAT; for a price with VAT included, what's left of it once its VAT is taken out. */
export const lineBase = (line: Pick<Line, "quantity" | "unitPrice"> & Partial<Line>, vatPayer = true) =>
  toMajor(vatPayer && line.unitPriceWithVat !== undefined ? gross(line as Line) - vatInside(gross(line as Line), line.vatRate ?? 0) : net(line));

/**
 * Document totals. VAT is computed once per rate from that rate's base and
 * rounded to the minor unit (the usual way in CZ, SK and SE), so it matches the
 * recap table. Lines priced with VAT included (`unitPriceWithVat`) add their
 * VAT worked out downwards from their sum per rate, so they total exactly what
 * the customer was told. Non-payers charge no VAT at all.
 */
export function totals(lines: readonly Line[], vatPayer: boolean): Totals {
  const sum = (ls: readonly Line[], f: (l: Line) => number) => ls.reduce((s, l) => s + f(l), 0);
  if (!vatPayer) {
    const base = sum(lines, net);
    return { base: toMajor(base), vat: 0, total: toMajor(base), byRate: [] };
  }
  const rates = [...new Set(lines.map((l) => l.vatRate))].sort((a, b) => b - a);
  const byRate = rates.map((rate) => {
    const of = lines.filter((l) => l.vatRate === rate);
    const upwards = sum(
      of.filter((l) => !priceIncludesVat(l)),
      net,
    );
    const included = sum(of.filter(priceIncludesVat), gross);
    const vat = Math.round((upwards * rate) / 100) + vatInside(included, rate);
    return { rate, base: upwards + included - vatInside(included, rate), vat };
  });
  const base = byRate.reduce((s, r) => s + r.base, 0);
  const vat = byRate.reduce((s, r) => s + r.vat, 0);
  return {
    base: toMajor(base),
    vat: toMajor(vat),
    total: toMajor(base + vat),
    byRate: byRate.map((r) => ({ rate: r.rate, base: toMajor(r.base), vat: toMajor(r.vat) })),
  };
}

/** The base of an amount that includes VAT (e.g. a margin view for a VAT payer). */
export const withoutVat = (gross: number, rate: number) => toMajor(Math.round(toMinor(gross) / (1 + rate / 100)));

// --- Document numbering -----------------------------------------------------

/** `{YYYY}`, `{YY}`, `{MM}` and one run of `{N…}` (its length is the zero padding), plus any literal prefix: `FV{YYYY}{NNNN}`. */
export function numberFormatProblem(format: string): string | null {
  const runs = format.match(/\{N+\}/g) ?? [];
  if (runs.length !== 1) return "needs exactly one {NNN} for the sequence";
  const rest = format.replace(/\{N+\}|\{YYYY\}|\{YY\}|\{MM\}/g, "");
  if (/[{}]/.test(rest)) return "unknown placeholder (use {YYYY}, {YY}, {MM} and {NNN})";
  if (format.length > 40) return "too long";
  return null;
}

export function formatDocumentNumber(format: string, date: { year: number; month?: number }, seq: number): string {
  return format
    .replace("{YYYY}", String(date.year))
    .replace("{YY}", String(date.year % 100).padStart(2, "0"))
    .replace("{MM}", String(date.month ?? 1).padStart(2, "0"))
    .replace(/\{(N+)\}/, (_, n: string) => String(seq).padStart(n.length, "0"));
}

/** Whether a series restarts: yearly when the format has a year, monthly when it also has a month, never otherwise. */
export function seriesPeriod(format: string, date: { year: number; month: number }): string {
  if (format.includes("{MM}")) return `${date.year}-${String(date.month).padStart(2, "0")}`;
  if (format.includes("{YY")) return String(date.year);
  return "all";
}

// --- IBAN -------------------------------------------------------------------

/** IBAN lengths per country (ISO 13616 registry), for the countries most likely to appear. */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AT: 20,
  BE: 16,
  CH: 21,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  HR: 21,
  HU: 28,
  IE: 22,
  IT: 27,
  LT: 20,
  LU: 20,
  LV: 21,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
};

export const normalizeIban = (text: string) => text.replace(/\s/g, "").toUpperCase();

/** ISO 7064 mod 97-10 over the rearranged IBAN, in chunks so it never needs big integers. */
export const ibanRemainder = (iban: string) =>
  [...(iban.slice(4) + iban.slice(0, 4))]
    .map((ch) => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch))
    .join("")
    .match(/.{1,9}/g)!
    .reduce((r, chunk) => Number(String(r) + chunk) % 97, 0);

export function isValidIban(text: string): boolean {
  const iban = normalizeIban(text);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const length = IBAN_LENGTHS[iban.slice(0, 2)];
  if (length !== undefined && iban.length !== length) return false;
  return ibanRemainder(iban) === 1;
}

/** An IBAN from a country code and its BBAN (the domestic part), with the check digits computed. */
export function ibanFromBban(country: string, bban: string): string {
  const check = 98 - ibanRemainder(`${country.toUpperCase()}00${bban}`);
  return `${country.toUpperCase()}${String(check).padStart(2, "0")}${bban}`;
}

/** "CZ6508000000192000145399" → "CZ65 0800 0000 1920 0014 5399". */
export const formatIban = (iban: string) => normalizeIban(iban).replace(/(.{4})(?=.)/g, "$1 ");

// --- Text for payment codes -------------------------------------------------

/** Plain ASCII without diacritics, trimmed to `max`: what banking apps read most reliably. */
export function asciiText(text: string, max: number, forbidden = ""): string {
  let out = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\x20-\x7e]/g, " ");
  for (const ch of forbidden) out = out.split(ch).join(" ");
  return out.replace(/\s+/g, " ").trim().slice(0, max).trim();
}

// --- Country profiles -------------------------------------------------------

export interface VatRates {
  /** First day these rates apply, `YYYY-MM-DD`. */
  readonly from: string;
  readonly standard: number;
  readonly reduced: readonly number[];
  /** Rates that exist but aren't standard or reduced (e.g. 0 for exempt supplies). */
  readonly other?: readonly number[];
}

export interface PaymentRequest {
  iban: string;
  bic?: string;
  amount: number;
  currency: string;
  /** A payment reference the payee matches on (variable symbol, OCR number, structured reference). */
  reference?: string | null;
  message?: string;
  /** `YYYY-MM-DD`. */
  dueDate?: string;
  recipient?: string;
}

export interface CountryProfile {
  /** ISO 3166-1 alpha-2. */
  readonly code: string;
  readonly currency: string;
  /** Newest last. */
  readonly vat: readonly VatRates[];
  /** The company registration number (IČO, organisationsnummer…): checks format and checksum. */
  companyIdValid?(id: string): boolean;
  /** A domestic account (`19-2000145399/0800`) as an IBAN, or null if it isn't valid. */
  domesticToIban?(text: string): string | null;
  /** The text of the payment QR code banking apps in this country read. */
  paymentQr?(request: PaymentRequest): string;
  /** Point-of-sale registration (fiscalization) the country has, for information; implementations live in apps. */
  readonly fiscalization?: { readonly name: string; readonly note: string };
}

/** The VAT rates in force on `date` (`YYYY-MM-DD`). */
export function vatRatesOn(profile: CountryProfile, date: string): VatRates {
  const found = [...profile.vat].reverse().find((r) => r.from <= date);
  if (!found) throw new Error(`no VAT rates for ${profile.code} on ${date}`);
  return found;
}

export function allowedVatRates(profile: CountryProfile, date: string): number[] {
  const r = vatRatesOn(profile, date);
  return [...new Set([r.standard, ...r.reduced, ...(r.other ?? [])])].sort((a, b) => b - a);
}

const registry = new Map<string, CountryProfile>();

/** Makes a profile available to `country(code)`; the country modules register themselves when imported. */
export function registerCountry(profile: CountryProfile): CountryProfile {
  registry.set(profile.code.toUpperCase(), profile);
  return profile;
}

export function country(code: string): CountryProfile {
  const p = registry.get(code.toUpperCase());
  if (!p) throw new Error(`country ${code} isn't registered: import "@hakeee/business/${code.toLowerCase()}"`);
  return p;
}

export const registeredCountries = () => [...registry.keys()].sort();

/** Weighted mod-11 check used by Czech and Slovak ids: the sum of digit × weight must divide by 11. */
export function mod11(digits: string, weights: readonly number[]): boolean {
  const padded = digits.padStart(weights.length, "0");
  return [...padded].reduce((sum, d, i) => sum + Number(d) * weights[i]!, 0) % 11 === 0;
}

/** Luhn (mod 10), used by Swedish organisation numbers and payment references. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function luhnCheckDigit(digits: string): number {
  for (let d = 0; d <= 9; d++) if (luhnValid(digits + d)) return d;
  throw new Error("unreachable");
}
