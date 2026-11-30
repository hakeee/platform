/** Sweden: VAT rates, organisation numbers and OCR payment references. */
import { luhnCheckDigit, luhnValid, registerCountry } from "./index.js";

/** Organisationsnummer: 10 digits (optionally `NNNNNN-NNNN`), Luhn-checked; the third digit is 2 or more for companies. */
export function isValidOrgNumber(text: string): boolean {
  const id = text.replace(/[\s-]/g, "");
  return /^\d{10}$/.test(id) && luhnValid(id);
}

/** An OCR reference: the digits plus a length digit and a Luhn check digit (the variant Bankgirot calls "hard"). */
export function ocrReference(digits: string): string {
  const withLength = digits + String((digits.length + 2) % 10);
  return withLength + luhnCheckDigit(withLength);
}

export const se = registerCountry({
  code: "SE",
  currency: "SEK",
  vat: [{ from: "2000-01-01", standard: 25, reduced: [12, 6], other: [0] }],
  companyIdValid: isValidOrgNumber,
  fiscalization: { name: "Kassaregister", note: "Certified cash registers with a control unit, registered with Skatteverket." },
});
