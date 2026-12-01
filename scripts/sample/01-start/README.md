# Howdunnit Billing Sample

Howdunnit Billing Sample invoices our customers. Every month on the 1st it works out what each customer owes and writes an invoice.

## Layout

- `src/config.ts` reads the region and the currency from `config/app.json`.
- `src/calendar.ts` and `src/invoice.ts` work out what a customer owes for part of a month.
- `tests/` has the unit tests. Run them with `npm test`.
