# Runbook

## Deploy

Deploy only through `scripts/ship.py`. Run `python scripts/ship.py billing prod` from a clean checkout of main. It uploads the build to the staging slot and swaps it live.

## Rollback

Run `python scripts/ship.py billing prod --rollback` to return to the previous build. It swaps the previous build, which the last deploy left in the staging slot, back to production.

## Invoice run

The run starts by itself on the 1st of the month. It writes one invoice per customer. Running it twice does no harm, because an invoice that already exists is skipped.

## Jobs

Jobs live in the `jobs` table of the billing database. A worker claims a job, runs it and marks it done. If a worker dies in the middle of a job, the job stays marked "claimed"; `requeueStale` puts it back in the queue after 15 minutes.

## Alerts

When a job fails, or a payment has failed as many times as `webhookMaxAttempts` allows, the service posts a failure alert to the Logic App `la-billing-alerts` (its address is in the `ALERT_ENDPOINT` setting of the app). The Logic App emails the on-call alias.
