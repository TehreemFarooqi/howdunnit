# Runbook

## Deploy

Deploy only through `scripts/ship.py`. Run `python scripts/ship.py billing prod` from a clean checkout of main. It uploads the build to the staging slot and swaps it live.

## Invoice run

The run starts by itself on the 1st of the month. It writes one invoice per customer. Running it twice does no harm, because an invoice that already exists is skipped.
