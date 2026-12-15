import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "./worker.js";

function environment() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const prepare = (sql, values = []) => ({
    bind: (...parameters) => prepare(sql, parameters),
    run: async () => sqlite.prepare(sql).run(...values),
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
  });
  return { sqlite, env: { DB: { prepare, batch: (statements) => Promise.all(statements.map((statement) => statement.all())) } } };
}

function visit(sessionId, { origin = "https://www.lefanlai.com", country = "NZ", gpc = "0", city = "Auckland" } = {}) {
  const request = new Request("https://reach.example/collect", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "Sec-GPC": gpc },
    body: JSON.stringify({ sessionId, path: "work", referrer: "https://example.org/private" }),
  });
  Object.defineProperty(request, "cf", { value: { country, city, region: "Auckland", latitude: "-36.854", longitude: "174.764" } });
  return request;
}

test("aggregates sessions by city, country and date across original and new records", async () => {
  const { env, sqlite } = environment();
  try {
    for (const request of [visit("session-0001"), visit("session-0001"), visit("session-0002", { country: "AU", city: "" })]) {
      assert.equal((await worker.fetch(request, env)).status, 204);
    }
    const old = Math.floor(Date.now() / 1000) - 10 * 86400;
    const archived = old - 35 * 86400;
    const archivedDate = new Date(archived * 1000).toISOString().slice(0, 10);
    const insertLegacy = sqlite.prepare("INSERT INTO visits (visited_at, visit_bucket, session_id, path, country_code, city, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const earlier = Math.floor(Date.now() / 1000) - 5;
    insertLegacy.run(earlier, Math.floor(earlier / 3600), "session-0001", "legacy", "NZ", "", null, null);
    insertLegacy.run(old, Math.floor(old / 3600), "session-older", "index", "GB", "London", 51.5072, -0.1276);
    insertLegacy.run(archived, Math.floor(archived / 3600), "session-archive", "index", "JP", "Tokyo", 35.68, 139.69);

    const summary = async (range) => (await worker.fetch(new Request("https://reach.example/summary?range=" + range), env)).json();
    const week = await summary("7d");
    assert.deepEqual(week.summary, { allTimeVisits: 4, firstDate: archivedDate, visits: 2, last24h: 2, countries: 2 });
    assert.deepEqual(week.countries, [{ code: "AU", visits: 1 }, { code: "NZ", visits: 1 }]);
    assert.deepEqual(week.origins, [
      { code: "AU", city: null, area: null, latitude: null, longitude: null, visits: 1 },
      { code: "NZ", city: "Auckland", area: "Auckland", latitude: -36.9, longitude: 174.8, visits: 1 },
    ]);
    assert.equal(week.daily.length, 7);
    assert.equal(week.daily.at(-1).visits, 2);
    assert.ok(week.daily.slice(0, -1).every((row) => row.visits === 0));
    const month = await summary("30d");
    assert.deepEqual(month.summary, { allTimeVisits: 4, firstDate: archivedDate, visits: 3, last24h: 2, countries: 3 });
    assert.equal(month.daily.length, 30);
    assert.deepEqual(Object.keys(month).sort(), ["countries", "daily", "origins", "range", "summary"]);
    assert.equal(month.daily.at(-11).visits, 1);

    const custom = await (await worker.fetch(new Request("https://reach.example/summary?from=" + archivedDate + "&to=" + archivedDate), env)).json();
    assert.equal(custom.range, "custom");
    assert.deepEqual(custom.summary, { allTimeVisits: 4, firstDate: archivedDate, visits: 1, last24h: 2, countries: 1 });
    assert.deepEqual(custom.countries, [{ code: "JP", visits: 1 }]);
    assert.deepEqual(custom.origins, [{ code: "JP", city: "Tokyo", area: null, latitude: 35.7, longitude: 139.7, visits: 1 }]);
    assert.deepEqual(custom.daily, [{ date: archivedDate, visits: 1 }]);

    for (const query of [
      "from=2025-02-30&to=2025-03-04",
      "from=2025-03-04&to=2025-03-01",
      "from=2020-01-01&to=2025-03-01",
      "from=2025-01-01",
    ]) {
      assert.equal((await worker.fetch(new Request("https://reach.example/summary?" + query), env)).status, 400);
    }

    const row = sqlite.prepare("SELECT path, referrer_host, city, region, latitude, longitude FROM visits WHERE session_id = ? AND path = 'index'").get("session-0001");
    assert.deepEqual({ ...row }, { path: "index", referrer_host: "Direct", city: "Auckland", region: "Auckland", latitude: -36.9, longitude: 174.8 });
  } finally { sqlite.close(); }
});

test("groups Hong Kong and Taiwan under China and retains their separate region and city counts", async () => {
  const { env, sqlite } = environment();
  try {
    const insert = sqlite.prepare(`
      INSERT INTO visits (visited_at, visit_bucket, session_id, path, country_code, city, region, latitude, longitude)
      VALUES (?, ?, ?, 'index', ?, ?, ?, ?, ?)
    `);
    const now = Math.floor(Date.now() / 1000);
    const yesterday = now - 86400;
    const currentBucket = Math.floor(now / 3600);
    const pastBucket = Math.floor(yesterday / 3600);
    insert.run(now, currentBucket, "session-shanghai", "CN", "Shanghai", "Shanghai", 31.2, 121.5);
    insert.run(yesterday, pastBucket, "session-taichung", "tw", "Taichung", "Taiwan", 24.1, 120.7);
    insert.run(now, currentBucket, "session-country-only", "TW", "", "", null, null);
    insert.run(yesterday, pastBucket, "session-shanghai", "TW", "Taichung", "Taiwan", 24.1, 120.7);
    insert.run(now, currentBucket, "session-aberdeen", "HK", "Aberdeen", "Hong Kong", 22.2, 114.2);
    insert.run(now, currentBucket, "session-hk-only", "hk", "", "", null, null);

    const response = await worker.fetch(new Request("https://reach.example/summary?range=30d"), env);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.summary.countries, 1);
    assert.equal(result.summary.visits, 5);
    assert.deepEqual(result.countries, [{ code: "CN", visits: 5 }]);
    assert.deepEqual(result.origins, [
      { code: "CN", city: "Shanghai", area: "Shanghai", latitude: 31.2, longitude: 121.5, visits: 1 },
      { code: "CN", regionCode: "HK", city: null, area: null, latitude: null, longitude: null, visits: 1 },
      { code: "CN", regionCode: "HK", city: "Aberdeen", area: null, latitude: 22.2, longitude: 114.2, visits: 1 },
      { code: "CN", regionCode: "TW", city: null, area: null, latitude: null, longitude: null, visits: 1 },
      { code: "CN", regionCode: "TW", city: "Taichung", area: null, latitude: 24.1, longitude: 120.7, visits: 1 },
    ]);
  } finally { sqlite.close(); }
});

test("handles untrusted origins, invalid sessions, opt-outs and unknown country codes", async () => {
  const { env, sqlite } = environment();
  try {
    assert.equal((await worker.fetch(visit("session-unknown", { origin: "https://unrelated.example" }), env)).status, 403);
    assert.equal((await worker.fetch(visit("bad"), env)).status, 400);
    assert.equal((await worker.fetch(visit("session-optout", { gpc: "1" }), env)).status, 204);
    assert.equal((await worker.fetch(visit("session-unknown", { country: "XX" }), env)).status, 204);
    const result = await (await worker.fetch(new Request("https://reach.example/summary"), env)).json();
    assert.equal(result.summary.firstDate, result.daily.at(-1).date);
    assert.deepEqual(result.summary, { allTimeVisits: 1, firstDate: result.daily.at(-1).date, visits: 1, last24h: 1, countries: 0 });
    assert.deepEqual(result.countries, []);
    assert.deepEqual(result.origins, []);
  } finally { sqlite.close(); }
});

test("records private activity once and keeps the public response aggregate", async () => {
  const { env, sqlite } = environment();
  try {
    const data = {
      id: "33333333-3333-4333-a333-333333333333",
      kind: "view", section: "work", previous: "index",
      source: "conference-qr", campaign: "chi-poster", device: "mobile",
    };
    const send = (event, headers) => worker.fetch(new Request("https://reach.example/collect", {
      method: "POST",
      headers: { Origin: "https://www.lefanlai.com", ...headers },
      body: JSON.stringify({ sessionId: "session-activity", event }),
    }), env);
    assert.equal((await send(data)).status, 204);
    assert.equal((await send(data)).status, 204);
    const click = { ...data, id: "44444444-4444-4444-a444-444444444444",
      kind: "paper", previous: undefined, target: "chi-search-2026", action: "pdf" };
    assert.equal((await send(click)).status, 204);
    assert.equal((await send({ ...click, action: "https://external.example" })).status, 400);
    assert.equal((await send({ ...click, id: "55555555-5555-4555-a555-555555555555" }, { "Sec-GPC": "1" })).status, 204);
    assert.deepEqual(
      sqlite.prepare("SELECT kind, section, previous_section, target, action, source, campaign, device FROM site_events ORDER BY event_id").all().map((row) => ({ ...row })),
      [
        { kind: "view", section: "work", previous_section: "index", target: "", action: "", source: "conference-qr", campaign: "chi-poster", device: "mobile" },
        { kind: "paper", section: "work", previous_section: "", target: "chi-search-2026", action: "pdf", source: "conference-qr", campaign: "chi-poster", device: "mobile" },
      ],
    );
    const response = await worker.fetch(new Request("https://reach.example/summary"), env);
    const result = await response.json();
    assert.equal(result.summary.allTimeVisits, 1);
    assert.deepEqual(Object.keys(result).sort(), ["countries", "daily", "origins", "range", "summary"]);
    assert.equal((await worker.fetch(new Request("https://reach.example/events"), env)).status, 404);
  } finally { sqlite.close(); }
});
