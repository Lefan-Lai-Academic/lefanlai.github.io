# Reach analytics

The integrated Site Traffic tab (`#traffic`) displays visits by country or territory and UTC daily totals for the latest seven or thirty days, or a custom period of up to 366 days. Historical daily totals are reconstructed from timestamped visits in D1. The all-time figure counts all stored browsing sessions, and the last-24-hours figure uses a rolling window. Both are independent of the selected period.

The Cloudflare Worker receives a random session identifier and derives an approximate country and, when available, city from the incoming request. Coordinates are rounded to one decimal place. The summary API publishes counts grouped by origin, without IP addresses, identifiers, or individual timestamps. The map draws one dot per counted session around each origin; records without a city fall back to a country or territory label when available. The frontend does not send visit events from local previews and honours Global Privacy Control and Do Not Track.

`POST /collect` accepts visit events from the configured site origins. `GET /summary?range=7d` and `GET /summary?range=30d` return aggregated statistics. Custom periods use `GET /summary?from=YYYY-MM-DD&to=YYYY-MM-DD` with both dates included. `GET /health` checks service availability.

## Deployment

Use the existing `lefan-reach` D1 database and Worker configuration in `wrangler.toml`. On a new installation, copy `wrangler.toml.example` locally, set the account and database IDs, and run `schema.sql` before deploying. Existing installations do not need a database migration. Keep the local Wrangler configuration and credentials out of Git.

Run the in-memory integration checks with Node 24 or newer:

```sh
node --test reach-analytics/worker.test.mjs
```
