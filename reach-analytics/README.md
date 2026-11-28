# Reach analytics

The integrated `#reach` tab displays visits by country or territory and UTC daily totals over the latest seven or thirty calendar days, including today. Visits are counted by temporary browsing-session key and are not a count of unique people. The last-24-hours figure uses a rolling window.

The Cloudflare Worker receives a random session identifier and derives the approximate country from the incoming request. New records do not store IP addresses, referrers, device information, city names, or coordinates. The summary API returns aggregate counts only. The frontend does not send visit events from local previews and honours Global Privacy Control and Do Not Track.

`POST /collect` accepts visit events from the configured site origins. `GET /summary?range=7d` and `GET /summary?range=30d` return aggregated statistics. `GET /health` checks service availability.

## Deployment

Use the existing `lefan-reach` D1 database and Worker configuration in `wrangler.toml`. On a new installation, copy `wrangler.toml.example` locally, set the account and database IDs, and run `schema.sql` before deploying. Existing installations do not need a database migration. Keep the local Wrangler configuration and credentials out of Git.

Run the in-memory integration checks with Node 24 or newer:

```sh
node --test reach-analytics/worker.test.mjs
```
