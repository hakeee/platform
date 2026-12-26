import { A4_SIZE as A4, openPdf, rgb, wrapText, type PDFDocument, type PDFFont, type PDFPage } from "@hakeee/export/pdf";
import { createTranslator, formatDate, formatMoney, formatNumber } from "@hakeee/i18n";
import qrcode from "qrcode-generator";
import type { Invoice } from "./contract.js";
import { billingStrings } from "./strings.js";

/** An invoice as a PDF: the page people print, mail and archive, with the logo and the payment QR code drawn in it. */

export interface Logo {
  mimeType: "image/png" | "image/jpeg";
  data: Uint8Array;
}

const MARGIN = 48;
const INK = rgb(0.11, 0.11, 0.11);
const MUTED = rgb(0.42, 0.42, 0.42);
const RULE = rgb(0.82, 0.82, 0.82);
const RED = rgb(0.75, 0.12, 0.12);

const embed = (doc: PDFDocument, logo: Logo) => (logo.mimeType === "image/png" ? doc.embedPng(logo.data) : doc.embedJpg(logo.data));
/** Throws when a logo can't be drawn. */
export async function checkLogo(logo: Logo): Promise<void> {
  const { doc } = await openPdf("logo");
  await embed(doc, logo);
}

export async function invoicePdf(invoice: Invoice, options: { language: string; logo: Logo | null; qr: string | null }): Promise<Uint8Array> {
  const { language } = options;
  const t = createTranslator(billingStrings, language);
  const money = (n: number) => formatMoney(n, invoice.currency, language);
  const day = (iso: string) => formatDate(iso, language);
  const vatPayer = invoice.seller.vatPayer;
  const title = invoice.kind === "credit" ? t("creditNote") : vatPayer ? t("pdf.taxInvoice") : t("invoice");
  const { doc, regular, bold } = await openPdf(`${title} ${invoice.number ?? `(${t("status.draft")})`}`);
  doc.setAuthor(invoice.seller.name);

  let page: PDFPage = doc.addPage([A4.width, A4.height]);
  let y = A4.height - MARGIN;
  const right = A4.width - MARGIN;
  const width = right - MARGIN;
  const text = (s: string, x: number, at: number, o: { font?: PDFFont; size?: number; color?: typeof INK; align?: "right" } = {}) => {
    const font = o.font ?? regular;
    const size = o.size ?? 9;
    page.drawText(s, { x: o.align ? x - font.widthOfTextAtSize(s, size) : x, y: at, size, font, color: o.color ?? INK });
  };
  const rule = (at: number, from = MARGIN) => page.drawLine({ start: { x: from, y: at }, end: { x: right, y: at }, thickness: 0.6, color: RULE });
  /** A new page when fewer than `needed` points are left above the footer. */
  const room = (needed: number) => {
    if (y - needed >= MARGIN + 40) return false;
    page = doc.addPage([A4.width, A4.height]);
    y = A4.height - MARGIN;
    return true;
  };

  // --- what it is ---
  if (options.logo) {
    const image = await embed(doc, options.logo);
    const scale = Math.min(160 / image.width, 52 / image.height, 1);
    page.drawImage(image, { x: MARGIN, y: y - image.height * scale, width: image.width * scale, height: image.height * scale });
  }
  text(title, right, y - 14, { font: bold, size: 16, align: "right" });
  if (invoice.number) text(invoice.number, right, y - 32, { size: 11, align: "right", color: MUTED });
  y -= 70;
  const stamp = invoice.status === "draft" ? t("pdf.draft") : invoice.status === "void" ? t("status.void") : null;
  if (stamp) {
    text(stamp.toLocaleUpperCase(language), MARGIN, y, { font: bold, size: 11, color: RED });
    y -= 20;
  }

  // --- from whom, to whom ---
  const party = (label: string, x: number, name: string, lines: readonly string[]) => {
    let at = y;
    text(label, x, at, { size: 8, color: MUTED });
    at -= 14;
    for (const part of wrapText(name, bold, 11, width / 2 - 12)) {
      text(part, x, at, { font: bold, size: 11 });
      at -= 14;
    }
    for (const line of lines.filter((l) => l.trim()))
      for (const part of wrapText(line, regular, 9, width / 2 - 12)) {
        text(part, x, at);
        at -= 12;
      }
    return at;
  };
  const ids = (p: { companyId?: string; vatId?: string }) => [
    p.companyId ? `${t("companyId")}: ${p.companyId}` : "",
    p.vatId ? `${t("vatId")}: ${p.vatId}` : "",
  ];
  y =
    Math.min(
      party(t("seller"), MARGIN, invoice.seller.name, [invoice.seller.address, ...ids(invoice.seller), vatPayer ? "" : t("noVatPayer")]),
      party(t("customer"), MARGIN + width / 2 + 12, invoice.customer.name, [invoice.customer.address ?? "", ...ids(invoice.customer)]),
    ) - 10;
  rule(y);
  y -= 18;

  // --- when, and where to pay ---
  const facts = (rows: readonly (readonly [string, string])[], x: number, indent: number) =>
    rows.forEach(([label, value], i) => {
      text(label, x, y - i * 14, { color: MUTED });
      text(value, x + indent, y - i * 14);
    });
  const dates = [
    [t("issueDate"), day(invoice.issueDate)],
    ...(vatPayer ? [[t("taxableDate"), day(invoice.taxableDate)]] : []),
    [t("dueDate"), day(invoice.dueDate)],
  ] as [string, string][];
  const pay = [
    ...(invoice.seller.iban ? [["IBAN", invoice.seller.iban.replace(/\s/g, "").replace(/(.{4})(?=.)/g, "$1 ")]] : []),
    ...(invoice.seller.bic ? [["BIC", invoice.seller.bic]] : []),
    ...(invoice.reference ? [[t("reference"), invoice.reference]] : []),
  ] as [string, string][];
  facts(dates, MARGIN, 95);
  facts(pay, MARGIN + width / 2 + 12, 82);
  y -= Math.max(dates.length, pay.length) * 14 + 14;

  // --- what for ---
  const cols = vatPayer ? { quantity: right - 215, price: right - 135, vat: right - 95 } : { quantity: right - 175, price: right - 85, vat: 0 };
  const head = () => {
    text(t("text"), MARGIN, y, { size: 8, color: MUTED });
    text(t("quantity"), cols.quantity, y, { size: 8, color: MUTED, align: "right" });
    text(t("unitPrice"), cols.price, y, { size: 8, color: MUTED, align: "right" });
    if (vatPayer) text(t("vatRate"), cols.vat, y, { size: 8, color: MUTED, align: "right" });
    text(vatPayer ? t("base") : t("total"), right, y, { size: 8, color: MUTED, align: "right" });
    y -= 6;
    rule(y);
    y -= 13;
  };
  head();
  for (const line of invoice.lines) {
    const words = wrapText(line.text, regular, 9, cols.quantity - MARGIN - 60);
    if (room(words.length * 12 + 6)) head();
    text(`${formatNumber(line.quantity, language)}${line.unit ? ` ${line.unit}` : ""}`, cols.quantity, y, { align: "right" });
    text(money(line.unitPrice), cols.price, y, { align: "right" });
    if (vatPayer) text(`${line.vatRate} %`, cols.vat, y, { align: "right" });
    text(money(line.base), right, y, { align: "right" });
    words.forEach((w, i) => text(w, MARGIN, y - i * 12));
    y -= (words.length - 1) * 12 + 6;
    rule(y);
    y -= 13;
  }

  // --- how much ---
  room(vatPayer ? 150 + invoice.byRate.length * 13 : 150);
  const top = y;
  const sum = (label: string, value: string, strong = false) => {
    text(label, right - 230, y, strong ? { font: bold, size: 11 } : { color: MUTED });
    text(value, right, y, { ...(strong ? { font: bold, size: 11 } : {}), align: "right" });
    y -= strong ? 17 : 13;
  };
  y -= 4;
  for (const r of invoice.byRate) sum(`${t("vat")} ${r.rate} % (${money(r.base)})`, money(r.vat));
  sum(t("total"), money(invoice.total), true);
  if (invoice.paid !== 0) sum(t("paid"), money(invoice.paid));
  if (invoice.due !== 0) sum(t("due"), money(invoice.due), true);

  if (options.qr) {
    const code = qrcode(0, "M");
    code.addData(options.qr);
    code.make();
    const n = code.getModuleCount();
    const size = 104;
    const cell = size / (n + 8); // a quiet zone of four cells around it
    page.drawRectangle({ x: MARGIN, y: top - size, width: size, height: size, color: rgb(1, 1, 1) });
    for (let row = 0; row < n; row++)
      for (let col = 0; col < n; col++)
        if (code.isDark(row, col))
          page.drawRectangle({ x: MARGIN + (col + 4) * cell, y: top - (row + 5) * cell, width: cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
    text(t("payByQr"), MARGIN, top - size - 8, { size: 8, color: MUTED });
    y = Math.min(y, top - size - 22);
  }
  if (invoice.notes) {
    y -= 8;
    for (const line of wrapText(invoice.notes, regular, 9, width)) {
      room(12);
      text(line, MARGIN, y);
      y -= 12;
    }
  }

  // --- the footer, on every page ---
  const footer = invoice.seller.footer ? wrapText(invoice.seller.footer, regular, 7.5, width - 60).slice(0, 4) : [];
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    page = p;
    footer.forEach((line, n) => text(line, MARGIN, MARGIN - 6 + (footer.length - 1 - n) * 10, { size: 7.5, color: MUTED }));
    if (pages.length > 1) text(`${i + 1} / ${pages.length}`, right, MARGIN - 6, { size: 7.5, color: MUTED, align: "right" });
  });
  return doc.save();
}
