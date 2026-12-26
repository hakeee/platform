import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { Cell, Column, ExportFile, Sheet } from "./index.js";

const require = createRequire(import.meta.url);
const fontFile = (name: string) => readFileSync(require.resolve(`dejavu-fonts-ttf/ttf/${name}`));

export interface PdfOptions {
  title: string;
  /** Lines under the title (period, organisation, generated at). */
  subtitle?: readonly string[];
  /** Formats cells per column type; defaults to plain `String()`. */
  format?: (value: Cell, type: NonNullable<Column["type"]>) => string;
  landscape?: boolean;
}

export { rgb, type PDFDocument, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

const A4: [number, number] = [595.28, 841.89];
/** An A4 page in points, upright. */
export const A4_SIZE = { width: A4[0], height: A4[1] };

/** An empty document with DejaVu Sans, for a layout of its own (an invoice) instead of `toPdf`'s tables. */
export async function openPdf(title: string): Promise<{ doc: PDFDocument; regular: PDFFont; bold: PDFFont }> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title);
  const regular = await doc.embedFont(fontFile("DejaVuSans.ttf"), { subset: true });
  const bold = await doc.embedFont(fontFile("DejaVuSans-Bold.ttf"), { subset: true });
  return { doc, regular, bold };
}

/** Splits text into lines that fit `width`: at words, inside a word only when it's longer than a line. Newlines stay. */
export function wrapText(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  const fits = (t: string) => font.widthOfTextAtSize(t, size) <= width;
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const longer = line ? `${line} ${word}` : word;
      if (fits(longer)) {
        line = longer;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (!fits(line) && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && !fits(line.slice(0, cut))) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}
const MARGIN = 40;
const SIZE = 9;
const ROW = 14;

/** Cuts text to fit `width`, ending in "…". */
function fit(text: string, font: PDFFont, width: number): string {
  if (font.widthOfTextAtSize(text, SIZE) <= width) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, SIZE) > width) t = t.slice(0, -1);
  return `${t}…`;
}

/**
 * A printable table report: title, subtitle lines, the sheets one after
 * another, page breaks with the header repeated, page numbers. DejaVu fonts,
 * so Czech, Slovak, Swedish and most European text renders.
 */
export async function toPdf(sheets: readonly Sheet[], options: PdfOptions): Promise<Uint8Array> {
  const { doc, regular, bold } = await openPdf(options.title);
  const [w, h] = options.landscape ? [A4[1], A4[0]] : A4;
  const format = options.format ?? ((v: Cell) => (v === null ? "" : String(v)));
  let page: PDFPage = doc.addPage([w, h]);
  let y = h - MARGIN;
  const newPage = () => {
    page = doc.addPage([w, h]);
    y = h - MARGIN;
  };

  page.drawText(options.title, { x: MARGIN, y: y - 14, size: 16, font: bold });
  y -= 24;
  for (const line of options.subtitle ?? []) {
    page.drawText(line, { x: MARGIN, y: y - 10, size: SIZE, font: regular, color: rgb(0.35, 0.35, 0.35) });
    y -= ROW;
  }
  y -= 8;

  for (const sheet of sheets) {
    const total = sheet.columns.reduce((s, c) => s + (c.width ?? 10), 0);
    const widths = sheet.columns.map((c) => ((c.width ?? 10) / total) * (w - 2 * MARGIN));
    const right = sheet.columns.map((c) => c.type === "money" || c.type === "number");
    const drawRow = (cells: readonly string[], font: PDFFont) => {
      let x = MARGIN;
      cells.forEach((text, i) => {
        const cw = widths[i] ?? 0;
        const t = fit(text, font, cw - 4);
        const tx = right[i] ? x + cw - 2 - font.widthOfTextAtSize(t, SIZE) : x + 2;
        page.drawText(t, { x: tx, y: y - 10, size: SIZE, font });
        x += cw;
      });
      y -= ROW;
    };
    const header = () => {
      drawRow(
        sheet.columns.map((c) => c.label),
        bold,
      );
      page.drawLine({ start: { x: MARGIN, y: y + 2 }, end: { x: w - MARGIN, y: y + 2 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
    };
    if (y < MARGIN + ROW * 4) newPage();
    if (sheets.length > 1) {
      page.drawText(sheet.name, { x: MARGIN, y: y - 12, size: 11, font: bold });
      y -= ROW + 6;
    }
    header();
    for (const row of sheet.rows) {
      if (y < MARGIN + ROW) {
        newPage();
        header();
      }
      drawRow(
        row.cells.map((v, i) => format(v, sheet.columns[i]?.type ?? "text")),
        row.bold ? bold : regular,
      );
    }
    y -= ROW;
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const label = `${i + 1} / ${pages.length}`;
    p.drawText(label, { x: w - MARGIN - regular.widthOfTextAtSize(label, 8), y: MARGIN / 2, size: 8, font: regular, color: rgb(0.5, 0.5, 0.5) });
  });
  return doc.save();
}

export async function pdfFile(sheets: readonly Sheet[], filename: string, options: PdfOptions): Promise<ExportFile> {
  return { filename, mimeType: "application/pdf", data: await toPdf(sheets, options) };
}
