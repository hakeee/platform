/** The EPC QR code ("Girocode"): a SEPA credit transfer in euro, read by banking apps across the euro area. */
import { asciiText, normalizeIban, type PaymentRequest } from "./index.js";

/**
 * EPC069-12 version 002, UTF-8. Either a structured reference (ISO 11649,
 * `RF…`) or free text goes in, never both; the BIC is optional inside the EEA.
 */
export function epcQr(request: PaymentRequest): string {
  if (request.currency !== "EUR") throw new Error("EPC QR codes are for euro payments only");
  if (request.amount < 0.01 || request.amount > 999_999_999.99) throw new Error("amount out of range for an EPC QR code");
  const structured =
    request.reference && /^RF\d{2}[A-Z0-9]{1,21}$/i.test(request.reference.replace(/\s/g, "")) ? request.reference.replace(/\s/g, "").toUpperCase() : "";
  const text = structured ? "" : asciiText([request.reference, request.message].filter(Boolean).join(" "), 140);
  return [
    "BCD",
    "002",
    "1",
    "SCT",
    request.bic?.replace(/\s/g, "").toUpperCase() ?? "",
    asciiText(request.recipient ?? "", 70),
    normalizeIban(request.iban),
    `EUR${request.amount.toFixed(2)}`,
    "",
    structured,
    text,
  ]
    .join("\n")
    .replace(/\n+$/, "");
}
