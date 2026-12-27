import { describe, expect, it } from "vitest";
import {
  allowedVatRates,
  country,
  formatDocumentNumber,
  formatIban,
  ibanFromBban,
  isValidIban,
  numberFormatProblem,
  registeredCountries,
  seriesPeriod,
  totals,
  vatRatesOn,
  withoutVat,
  lineBase,
} from "./index.js";
import { czechAccountToIban, isValidIco, spayd, variableSymbolOf } from "./cz.js";
import { epcQr } from "./eu.js";
import { isValidOrgNumber, ocrReference } from "./se.js";
import { isValidSlovakIco } from "./sk.js";

describe("money and VAT", () => {
  it("computes VAT per rate from each rate's base", () => {
    const t = totals(
      [
        { quantity: 3, unitPrice: 333.33, vatRate: 21 },
        { quantity: 1, unitPrice: 100, vatRate: 12 },
      ],
      true,
    );
    expect(t).toEqual({
      base: 1099.99,
      vat: 222,
      total: 1321.99,
      byRate: [
        { rate: 21, base: 999.99, vat: 210 },
        { rate: 12, base: 100, vat: 12 },
      ],
    });
    expect(totals([{ quantity: 1, unitPrice: 500, vatRate: 21 }], false)).toEqual({ base: 500, vat: 0, total: 500, byRate: [] });
    expect(withoutVat(1210, 21)).toBe(1000);
  });

  it("works VAT out downwards from prices that include it, so the total is exactly the price", () => {
    // Upwards from a price without VAT rounded to haléře, 100.00 at 21 % can't be reached: 82.64 makes 99.99, 82.65 makes 100.01.
    expect(totals([{ quantity: 1, unitPrice: 82.64, vatRate: 21 }], true).total).toBe(99.99);
    expect(totals([{ quantity: 1, unitPrice: 82.65, vatRate: 21 }], true).total).toBe(100.01);
    for (let price = 1; price <= 5000; price += 7) {
      const line = { quantity: 1, unitPrice: withoutVat(price, 21), vatRate: 21, unitPriceWithVat: price };
      expect(totals([line], true).total).toBe(price);
    }
    // An hour and a half at 900 an hour, two lessons at 500, and a book without VAT included.
    const t = totals(
      [
        { quantity: 1.5, unitPrice: 743.8, vatRate: 21, unitPriceWithVat: 900 },
        { quantity: 2, unitPrice: 413.22, vatRate: 21, unitPriceWithVat: 500 },
        { quantity: 1, unitPrice: 300, vatRate: 12 },
      ],
      true,
    );
    // 2,350 with VAT at 21 % (407.85 of it VAT), plus 300 + 36.
    expect(t).toEqual({
      base: 2242.15,
      vat: 443.85,
      total: 2686,
      byRate: [
        { rate: 21, base: 1942.15, vat: 407.85 },
        { rate: 12, base: 300, vat: 36 },
      ],
    });
    expect(lineBase({ quantity: 1, unitPrice: 82.64, vatRate: 21, unitPriceWithVat: 100 })).toBe(82.64);
    // Not a VAT payer: the price is the price.
    expect(totals([{ quantity: 1, unitPrice: 100, vatRate: 0, unitPriceWithVat: 100 }], false).total).toBe(100);
  });

  it("picks the VAT rates in force on a date", () => {
    expect(vatRatesOn(country("CZ"), "2023-12-31").reduced).toEqual([15, 10]);
    expect(allowedVatRates(country("CZ"), "2026-11-30")).toEqual([21, 12, 0]);
    expect(allowedVatRates(country("SK"), "2025-06-01")).toEqual([23, 19, 5, 0]);
    expect(registeredCountries()).toEqual(["CZ", "SE", "SK"]);
    expect(() => country("FR")).toThrow(/import/);
  });
});

describe("numbering", () => {
  it("formats numbers and knows when the series restarts", () => {
    expect(formatDocumentNumber("FV{YYYY}{NNNN}", { year: 2026 }, 7)).toBe("FV20260007");
    expect(formatDocumentNumber("{YY}{MM}-{NNN}", { year: 2026, month: 3 }, 12)).toBe("2603-012");
    expect(numberFormatProblem("{YYYY}")).toMatch(/exactly one/);
    expect(numberFormatProblem("{YYYY}{X}{NN}")).toMatch(/unknown/);
    expect(seriesPeriod("{YYYY}{NNNN}", { year: 2026, month: 5 })).toBe("2026");
    expect(seriesPeriod("{YY}{MM}{NNN}", { year: 2026, month: 5 })).toBe("2026-05");
    expect(seriesPeriod("A{NNNNN}", { year: 2026, month: 5 })).toBe("all");
  });
});

describe("IBAN", () => {
  it("validates, builds and formats", () => {
    expect(isValidIban("CZ65 0800 0000 1920 0014 5399")).toBe(true);
    expect(isValidIban("CZ65 0800 0000 1920 0014 5398")).toBe(false);
    expect(isValidIban("CZ6508000000192000145")).toBe(false); // wrong length for CZ
    expect(isValidIban("SE45 5000 0000 0583 9825 7466")).toBe(true);
    expect(ibanFromBban("DE", "370400440532013000")).toBe("DE89370400440532013000");
    expect(formatIban("cz6508000000192000145399")).toBe("CZ65 0800 0000 1920 0014 5399");
  });
});

describe("Czech Republic", () => {
  it("checks IČO and converts accounts", () => {
    expect(isValidIco("27074358")).toBe(true);
    expect(isValidIco("27074359")).toBe(false);
    expect(czechAccountToIban("19-2000145399/0800")).toBe("CZ6508000000192000145399");
    expect(czechAccountToIban("19-2000145398/0800")).toBeNull();
    expect(variableSymbolOf("FV20260007")).toBe("20260007");
  });

  it("writes QR Platba", () => {
    expect(
      spayd({ iban: "CZ6508000000192000145399", amount: 1950, currency: "CZK", reference: "20260007", message: "Faktura č. 20260007*", dueDate: "2026-12-14" }),
    ).toBe("SPD*1.0*ACC:CZ6508000000192000145399*AM:1950.00*CC:CZK*DT:20261214*MSG:Faktura c. 20260007*X-VS:20260007");
  });
});

describe("other countries", () => {
  it("checks Slovak and Swedish ids", () => {
    expect(isValidSlovakIco("35757442")).toBe(true);
    expect(isValidOrgNumber("556036-0793")).toBe(true);
    expect(isValidOrgNumber("556036-0794")).toBe(false);
    expect(ocrReference("12345")).toBe("1234574");
  });

  it("writes EPC QR codes with a structured reference or free text", () => {
    const base = { iban: "DE89 3704 0044 0532 0130 00", amount: 12.5, currency: "EUR", recipient: "Hundeschule Müller" };
    expect(epcQr({ ...base, reference: "RF18 5390 0754 7034" }).split("\n")).toEqual([
      "BCD",
      "002",
      "1",
      "SCT",
      "",
      "Hundeschule Muller",
      "DE89370400440532013000",
      "EUR12.50",
      "",
      "RF18539007547034",
    ]);
    expect(
      epcQr({ ...base, message: "Invoice 7" })
        .split("\n")
        .at(-1),
    ).toBe("Invoice 7");
    expect(() => epcQr({ ...base, currency: "CZK" })).toThrow(/euro/);
  });
});
