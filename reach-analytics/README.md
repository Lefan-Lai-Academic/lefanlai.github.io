# Reach analytics

The integrated Site Traffic tab (`#traffic`) displays visits by country or region and UTC daily totals for the latest seven or thirty days, or a custom period of up to 366 days. Historical daily totals are reconstructed from timestamped visits in D1. The all-time figure counts all stored browsing sessions, and the last-24-hours figure uses a rolling window. Both are independent of the selected period.

The summary API includes Hong Kong and Taiwan in the China total (`CN`). Their entries in `origins` also carry `regionCode` (`HK` or `TW`) so the site can show China (Hong Kong) and China (Taiwan) separately. The page counts the distinct groups in Top origins.

The Cloudflare Worker receives a random session identifier and derives an approximate country and, when available, city from the incoming request. Coordinates are rounded to one decimal place. The summary API publishes counts grouped by origin, without IP addresses, identifiers, or individual timestamps. The map shows each origin as a small, fixed-size dot. Select a dot to see its visit count. Records without a city use a country or territory label when available. The frontend does not send visit events from local previews and honours Global Privacy Control and Do Not Track.

`POST /collect` accepts visit events from the configured site origins. `GET /summary?range=7d` and `GET /summary?range=30d` return aggregated statistics. Custom periods use `GET /summary?from=YYYY-MM-DD&to=YYYY-MM-DD` with both dates included. `GET /health` checks service availability.

## Private activity

The `site_events` table records section views and transitions, clicks on tagged paper and project links, project expansions, and contact link clicks. Records include the time, a coarse device category, a source category or `utm_source`, and an optional `utm_campaign`. Use public labels for tagged links. Full referrer URLs, link URLs, and contact details are excluded. Section changes within one browsing session share the same temporary session ID. A PDF click measures a click on the site.

The activity table is readable in the authenticated D1 console. The public summary only uses `visits`. For example, to see the last 30 days of paper and project interactions:

```sql
SELECT kind, target, action, COUNT(*) AS clicks, COUNT(DISTINCT session_id) AS sessions
FROM site_events
WHERE recorded_at >= unixepoch('now', '-30 days') AND kind IN ('paper', 'project')
GROUP BY kind, target, action
ORDER BY clicks DESC;
```

For source, campaign, or device reporting, group by the corresponding column. For common section transitions, group `view` events by `previous_section` and `section`. An empty previous section marks an arrival. To exclude your own testing, visit the site once with `?analytics=off` on the browser and domain you use. Visit with `?analytics=on` to resume counting in that browser.

## Deployment

Use the existing `lefan-reach` D1 database and Worker configuration in `wrangler.toml`. Run `schema.sql` before deploying the Worker so the private activity table exists. The schema uses additive, repeatable statements. On a new installation, copy `wrangler.toml.example` locally and set the account and database IDs. Keep the local Wrangler configuration and credentials out of Git.

Run the in-memory integration checks with Node 24 or newer:

```sh
node --test reach-analytics/worker.test.mjs
```
