/**
 * One table model for every export: a sheet is columns and rows of plain
 * values. Writers turn it into CSV (here), Excel (`./xlsx`) or PDF (`./pdf`);
 * an accounting format is one more writer, not another report.
 */

export type Cell = string | number | boolean | null;

export interface Column {
  readonly label: string;
  /** How writers format the values: `money` and `number` right-align, `date` cells are ISO `YYYY-MM-DD`. */
  readonly type?: "text" | "number" | "money" | "date";
  /** Relative width, used by Excel (characters) and PDF (share of the page). */
  readonly width?: number;
}

export interface Row {
  readonly cells: readonly Cell[];
  /** A total or heading row. */
  readonly bold?: boolean;
}

export interface Sheet {
  readonly name: string;
  readonly columns: readonly Column[];
  readonly rows: readonly Row[];
  /** Currency for `money` columns (Excel and PDF formatting). */
  readonly currency?: string;
}

/** Rows from plain arrays (all non-bold). */
export const rows = (data: readonly (readonly Cell[])[]): Row[] => data.map((cells) => ({ cells }));

export interface ExportFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly data: Uint8Array;
}

/** JSON-safe form of a file, for contract outputs. */
export const toBase64File = (file: ExportFile) => ({ filename: file.filename, mimeType: file.mimeType, base64: Buffer.from(file.data).toString("base64") });

/** Text starting with `= + - @` (or a tab or CR) is a formula to spreadsheets; a leading `'` makes it plain text. */
export const neutralizeFormula = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);

export function csvCell(value: Cell, separator = ","): string {
  if (value === null) return "";
  // Numbers are never formulas; only typed text can be.
  const text = typeof value === "string" ? neutralizeFormula(value) : String(value);
  return text.includes(separator) || /["\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * CSV with a header row, CRLF line ends and a byte-order mark so Excel opens
 * UTF-8 correctly. Use `;` as the separator for locales with a decimal comma.
 */
export function toCsv(sheet: Sheet, { separator = ",", bom = true }: { separator?: string; bom?: boolean } = {}): string {
  const lines = [sheet.columns.map((c) => csvCell(c.label, separator)), ...sheet.rows.map((r) => r.cells.map((c) => csvCell(c, separator)))].map((l) =>
    l.join(separator),
  );
  return (bom ? "﻿" : "") + lines.join("\r\n") + "\r\n";
}

export function csvFile(sheet: Sheet, filename: string, options?: { separator?: string }): ExportFile {
  return { filename, mimeType: "text/csv; charset=utf-8", data: new TextEncoder().encode(toCsv(sheet, options)) };
}

/**
 * Parses CSV (RFC 4180: quotes, doubled quotes, newlines inside quotes) into
 * rows of strings, for imports. Detects `;` or `,` from the first line when
 * no separator is given, and drops a byte-order mark and blank lines.
 */
export function parseCsv(text: string, separator?: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = separator ?? (first.split(";").length > first.split(",").length ? ";" : ",");
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      out.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    out.push(row);
  }
  return out.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Header-mapped records from parsed rows: `columns` maps a field to the header
 * names it may appear under (case-insensitive), e.g. `{ title: ["title", "název"] }`.
 */
export function recordsFrom<K extends string>(
  table: readonly (readonly string[])[],
  columns: Readonly<Record<K, readonly string[]>>,
): { records: Record<K, string>[]; unmatched: string[] } {
  const [header = [], ...body] = table;
  const lower = header.map((h) => h.trim().toLowerCase());
  const fields = Object.keys(columns) as K[];
  const index = Object.fromEntries(fields.map((f) => [f, lower.findIndex((h) => columns[f].some((n) => n.toLowerCase() === h))])) as Record<K, number>;
  const used = new Set<number>(Object.values(index));
  return {
    records: body.map((r) => Object.fromEntries(fields.map((f) => [f, index[f] >= 0 ? (r[index[f]] ?? "").trim() : ""])) as Record<K, string>),
    unmatched: header.filter((_, i) => !used.has(i)),
  };
}
