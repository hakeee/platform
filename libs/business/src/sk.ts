/**
 * Slovakia: VAT rates and IČO. Payments use PAY by square (an LZMA-compressed,
 * base32hex-encoded format), not implemented yet; the EU's EPC QR (`./eu`) is
 * also read by many Slovak banking apps.
 */
import { registerCountry } from "./index.js";
import { epcQr } from "./eu.js";

/** Slovak IČO uses the same 8-digit weighted mod-11 rule as the Czech one. */
export function isValidSlovakIco(text: string): boolean {
  const id = text.replace(/\s/g, "").padStart(8, "0");
  if (!/^\d{8}$/.test(id)) return false;
  const sum = [...id.slice(0, 7)].reduce((s, d, i) => s + Number(d) * (8 - i), 0);
  return (11 - (sum % 11)) % 10 === Number(id[7]);
}

export const sk = registerCountry({
  code: "SK",
  currency: "EUR",
  vat: [
    { from: "2011-01-01", standard: 20, reduced: [10], other: [0] },
    { from: "2025-01-01", standard: 23, reduced: [19, 5], other: [0] },
  ],
  companyIdValid: isValidSlovakIco,
  paymentQr: epcQr,
  fiscalization: { name: "eKasa", note: "Cash registers connected online to the Financial Administration." },
});
