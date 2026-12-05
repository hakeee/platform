/** Czech Republic: VAT rates, IČO, domestic accounts and QR Platba (SPAYD). */
import { asciiText, ibanFromBban, mod11, normalizeIban, registerCountry, type PaymentRequest } from "./index.js";

/** IČO: 8 digits, the last a weighted mod-11 check digit. */
export function isValidIco(text: string): boolean {
  const id = text.replace(/\s/g, "").padStart(8, "0");
  if (!/^\d{8}$/.test(id)) return false;
  const sum = [...id.slice(0, 7)].reduce((s, d, i) => s + Number(d) * (8 - i), 0);
  return (11 - (sum % 11)) % 10 === Number(id[7]);
}

/** `[prefix-]number/bank` → its parts, or null when it isn't a valid Czech account (checksums included). */
export function parseCzechAccount(text: string): { prefix: string; number: string; bank: string } | null {
  const m = text.replace(/\s/g, "").match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
  if (!m) return null;
  const [, prefix = "", number = "", bank = ""] = m;
  if (prefix && !mod11(prefix, [10, 5, 8, 4, 2, 1])) return null;
  if (!mod11(number, [6, 3, 7, 9, 10, 5, 8, 4, 2, 1])) return null;
  return { prefix, number, bank };
}

export function czechAccountToIban(text: string): string | null {
  const a = parseCzechAccount(text);
  return a ? ibanFromBban("CZ", a.bank + a.prefix.padStart(6, "0") + a.number.padStart(10, "0")) : null;
}

/** The variable symbol: a document number's digits, at most 10 (the last ones), no leading zeros. */
export const variableSymbolOf = (number: string) =>
  number
    .replace(/\D/g, "")
    .slice(-10)
    .replace(/^0+(?=\d)/, "");

/**
 * QR Platba (Short Payment Descriptor, SPAYD 1.0): `SPD*1.0*ACC:CZ…*AM:1950.00*CC:CZK*X-VS:…`.
 * Every Czech banking app reads it; Slovak apps don't (they use PAY by square).
 */
export function spayd(request: PaymentRequest): string {
  const fields = [
    "SPD",
    "1.0",
    `ACC:${normalizeIban(request.iban)}${request.bic ? `+${request.bic.replace(/\s/g, "").toUpperCase()}` : ""}`,
    `AM:${request.amount.toFixed(2)}`,
    `CC:${request.currency}`,
  ];
  if (request.dueDate) fields.push(`DT:${request.dueDate.replaceAll("-", "")}`);
  const message = request.message && asciiText(request.message, 60, "*");
  if (message) fields.push(`MSG:${message}`);
  const recipient = request.recipient && asciiText(request.recipient, 35, "*");
  if (recipient) fields.push(`RN:${recipient}`);
  const vs = request.reference?.replace(/\D/g, "").slice(0, 10);
  if (vs) fields.push(`X-VS:${vs}`);
  return fields.join("*");
}

export const cz = registerCountry({
  code: "CZ",
  currency: "CZK",
  // From 2024 the two reduced rates (10 and 15) became one, 12.
  vat: [
    { from: "2015-01-01", standard: 21, reduced: [15, 10], other: [0] },
    { from: "2024-01-01", standard: 21, reduced: [12], other: [0] },
  ],
  companyIdValid: isValidIco,
  domesticToIban: czechAccountToIban,
  paymentQr: spayd,
  fiscalization: { name: "EET 2.0", note: "Contact payments (in person, any method incl. QR) are registered from 1 Jan 2027 (zákon č. 180/2026 Sb.)." },
});
