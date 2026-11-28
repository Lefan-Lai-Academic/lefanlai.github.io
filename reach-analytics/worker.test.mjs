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

function visit(sessionId, { origin = "https://www.lefanlai.com", country = "NZ", gpc = "0" } = {}) {
  const request = new Request("https://reach.example/collect", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "Sec-GPC": gpc },
    body: JSON.stringify({ sessionId, path: "work", referrer: "https://example.org/private" }),
  });
  Object.defineProperty(request, "cf", { value: { country, city: "Auckland", latitude: "-36.85", longitude: "174.76" } });
  return request;
}

test("aggregates sessions by country and date across original and new records", async () => {
  const { env, sqlite } = environment();
  try {
    for (const request of [visit("session-0001"), visit("session-0001"), visit("session-0002", { country: "AU" })]) {
      assert.equal((await worker.fetch(request, env)).status, 204);
    }
    const old = Math.floor(Date.now() / 1000) - 10 * 86400;
    sqlite.prepare("INSERT INTO visits (visited_at, visit_bucket, session_id, path, country_code, city, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(old, Math.floor(old / 3600), "session-older", "index", "GB", "London", 51.5072, -0.1276);

    const summary = async (range) => (await worker.fetch(new Request("https://reach.example/summary?range=" + range), env)).json();
    const week = await summary("7d");
    assert.deepEqual(week.summary, { visits: 2, last24h: 2, countries: 2 });
    assert.deepEqual(week.countries, [{ code: "AU", visits: 1 }, { code: "NZ", visits: 1 }]);
    assert.equal(week.daily.length, 7);
    assert.equal(week.daily.at(-1).visits, 2);
    assert.ok(week.daily.slice(0, -1).every((row) => row.visits === 0));
    const month = await summary("30d");
    assert.deepEqual(month.summary, { visits: 3, last24h: 2, countries: 3 });
    assert.equal(month.daily.length, 30);
    assert.deepEqual(Object.keys(month).sort(), ["countries", "daily", "range", "summary"]);
    assert.equal(month.daily.at(-11).visits, 1);

    const row = sqlite.prepare("SELECT path, referrer_host, city, latitude, longitude FROM visits WHERE session_id = ?").get("session-0001");
    assert.deepEqual({ ...row }, { path: "index", referrer_host: "Direct", city: "", latitude: null, longitude: null });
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
    assert.deepEqual(result.summary, { visits: 1, last24h: 1, countries: 0 });
    assert.deepEqual(result.countries, []);
  } finally { sqlite.close(); }
});
