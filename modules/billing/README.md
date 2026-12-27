# @hakeee/module-billing

`billing`: invoices and credit notes for whatever the app bills: price list, VAT per country and date from libs/business, numbering, payments, payment QR; the app gives the customer, `customerOf`; issued invoices are kept on erasure; RecordInvoices

- `pdf` draws an invoice (./pdf in libs/export has the fonts) with the org's logo (`setLogo`, PNG or JPEG) and the payment QR, in the customer's
  `language` (`customerOf`, else `defaultLanguage`).
- `createBillingServer({ send })`: the app emails it (messaging, the PDF attached); without it there's no "Send by email".
- A line's `ref` says what it bills in the app's words (`entry:12`). `billed({ refs })` answers which are on an invoice, so the app never bills one
  twice: removing the line or the draft, voiding, or an issued credit note frees it.

- A line may carry `unitPriceWithVat`: the price including VAT that the customer was quoted. The invoice then adds up to
  it exactly (`totals` in libs/business); editing the line's price or rate in the editor drops it.
- An invoice counts as paid once its payments reach the total, overpaid included (its due amount goes below zero).

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
