# @hakeee/business

money, VAT per date, IBAN, document numbering; country profiles ./cz (IČO, accounts, QR Platba), ./sk, ./se, ./eu (EPC QR)

- `totals(lines, vatPayer)`: base, VAT and total per rate. A line's `unitPrice` is without VAT and its VAT is worked
  out upwards; a line with `unitPriceWithVat` (the price the customer was told) has its VAT worked out downwards from
  that, so the total is exactly that price (100 with 21 % is 82.64 + 17.36, not 99.99). `lineBase` is one line's base.

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
