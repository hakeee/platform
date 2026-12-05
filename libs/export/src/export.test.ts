import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { csvCell, parseCsv, recordsFrom, rows, toCsv, type Sheet } from "./index.js";
import { toPdf } from "./pdf.js";
import { toXlsx } from "./xlsx.js";

const sheet: Sheet = {
  name: "Lessons",
  currency: "CZK",
  columns: [{ label: "Date", type: "date" }, { label: "Title" }, { label: "Amount", type: "money" }],
  rows: [
    ...rows([
      ["2026-11-30", '=HYPERLINK("x")', 450],
      ["2026-12-01", 'Agility, "pro"', 300.5],
    ]),
    { cells: ["", "Total", 750.5], bold: true },
  ],
};

describe("csv", () => {
  it("neutralizes formulas, quotes and adds a BOM", () => {
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell(-1)).toBe("-1");
    expect(csvCell(null)).toBe("");
    const text = toCsv(sheet);
    expect(text.startsWith("﻿Date,Title,Amount\r\n")).toBe(true);
    expect(text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(text).toContain(`"Agility, ""pro"""`);
  });

  it("parses what it writes, and semicolon files", () => {
    const parsed = parseCsv(toCsv(sheet));
    expect(parsed[0]).toEqual(["Date", "Title", "Amount"]);
    expect(parsed[2]).toEqual(["2026-12-01", 'Agility, "pro"', "300.5"]);
    expect(parseCsv('Název;Stav\r\nKoupit kužely;Hotovo\n\n"Dva\nřádky";\n')).toEqual([
      ["Název", "Stav"],
      ["Koupit kužely", "Hotovo"],
      ["Dva\nřádky", ""],
    ]);
  });

  it("maps headers to fields", () => {
    const { records, unmatched } = recordsFrom(
      [
        ["Název", "Termín", "Poznámka"],
        ["Koupit kužely", "2026-12-01", "x"],
      ],
      { title: ["title", "název"], due: ["due", "termín"] },
    );
    expect(records).toEqual([{ title: "Koupit kužely", due: "2026-12-01" }]);
    expect(unmatched).toEqual(["Poznámka"]);
  });
});

describe("xlsx and pdf", () => {
  it("writes a workbook with typed cells", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await toXlsx([sheet])) as never);
    const ws = wb.getWorksheet("Lessons")!;
    expect(ws.getCell("B2").value).toBe('=HYPERLINK("x")');
    expect(ws.getCell("A2").value).toBeInstanceOf(Date);
    expect(ws.getCell("C4").value).toBe(750.5);
    expect(ws.getRow(4).font?.bold).toBe(true);
  });

  it("writes a paged PDF", async () => {
    const many: Sheet = { ...sheet, rows: rows(Array.from({ length: 120 }, (_, i) => ["2026-11-30", `Lekce č. ${i} – Žluťoučký kůň`, i])) };
    const doc = await PDFDocument.load(await toPdf([many], { title: "Přehled", subtitle: ["Listopad 2026"] }));
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getTitle()).toBe("Přehled");
  });
});
