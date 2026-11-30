import ExcelJS from "exceljs";
import type { ExportFile, Sheet } from "./index.js";

const MONEY_FORMATS: Readonly<Record<string, string>> = { CZK: '#,##0.00 "Kč"', EUR: '#,##0.00 "€"', SEK: '#,##0.00 "kr"' };

/** An Excel workbook with one worksheet per sheet. Cells are typed values, never parsed, so text that looks like a formula stays text. */
export async function toXlsx(sheets: readonly Sheet[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = workbook.addWorksheet(sheet.name.slice(0, 31).replace(/[\\/?*[\]:]/g, " ") || "Sheet");
    ws.columns = sheet.columns.map((c) => ({ header: c.label, width: c.width ?? Math.max(10, c.label.length + 2) }));
    ws.getRow(1).font = { bold: true };
    sheet.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      if (c.type === "money") col.numFmt = MONEY_FORMATS[sheet.currency ?? ""] ?? "#,##0.00";
      if (c.type === "number") col.numFmt = "#,##0.##";
      if (c.type === "date") col.numFmt = "yyyy-mm-dd";
    });
    for (const row of sheet.rows) {
      const values = row.cells.map((v, i) => {
        if (sheet.columns[i]?.type === "date" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
          const [y, m, d] = v.split("-").map(Number);
          return new Date(Date.UTC(y!, m! - 1, d!));
        }
        return v;
      });
      const added = ws.addRow(values);
      if (row.bold) added.font = { bold: true };
    }
    ws.views = [{ state: "frozen", ySplit: 1 }];
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

export async function xlsxFile(sheets: readonly Sheet[], filename: string): Promise<ExportFile> {
  return { filename, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: await toXlsx(sheets) };
}
