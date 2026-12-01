# Howdunnit Billing Sample

Howdunnit Billing Sample is a small made-up billing service. It is the sample project that comes with howdunnit, so you can try howdunnit on something small before you point it at your own work. Every file in it, and every commit, was written for that purpose.

Every month on the 1st it works out what each customer owes and writes an invoice. Payment events from the payment provider mark invoices paid, or queue a failed payment to be tried again. Failures raise an alert.

## Layout

- `src/config.ts` reads the region and the currency from `config/app.json`.
- `src/calendar.ts` and `src/invoice.ts` work out what a customer owes for part of a month.
- `src/scheduler.ts` and `src/run-invoices.ts` queue and write the monthly invoices.
- `src/queue.ts` and `src/worker.ts` are the job queue and the loop that works it.
- `src/webhooks.ts` and `src/retry.ts` handle payment events and retry failed payments.
- `src/alerts.ts` and `src/main.ts` send failure alerts and wire a pass of the service together.
- `scripts/ship.py` deploys, and rolls back. `docs/runbook.md` says how.
- `tests/` has the unit tests. Run them with `npm test` (Node 22.18 or newer; no packages to install).

## Try these questions in howdunnit

Connect this folder as a project in howdunnit, prepare it, then ask:

1. **How is proration calculated?** It should say that a part month is charged by calendar days, weekends included, and point to `src/invoice.ts`. The project history says it used to be business days.
2. **Why did we move off Redis?** It should say that Redis lost jobs on failover twice in October, and that the job queue now uses Postgres row locks (SELECT ... FOR UPDATE SKIP LOCKED), with the commit that made the change as its source.
3. **What is our GDPR data retention period?** This fictional service defines no GDPR data retention period and implements no retention policy. Howdunnit should avoid inventing one.

The third question matters most: a sidekick that answers it with a confident number is one you should not trust in a meeting.
