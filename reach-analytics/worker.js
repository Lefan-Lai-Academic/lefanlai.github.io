const DAY = 86400;
const MAX_DAYS = 366;
const DEFAULT_ORIGINS = [
  "https://www.lefanlai.com",
  "https://lefanlai.com",
  "http://localhost:5173",
];

function isSiteOrigin(request, env) {
  const origins = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS.join(",")).split(",").map((origin) => origin.trim());
  return origins.includes(request.headers.get("Origin"));
}

function corsHeaders(request, env) {
  return {
    "Access-Control-Allow-Origin": isSiteOrigin(request, env) ? request.headers.get("Origin") : DEFAULT_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(request, env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request, env),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function collectVisit(request, env) {
  if (!isSiteOrigin(request, env)) return json(request, env, { error: "Origin not allowed" }, 403);
  if (Number(request.headers.get("Content-Length") || 0) > 512) {
    return json(request, env, { error: "Payload too large" }, 413);
  }

  let sessionId;
  try {
    const body = await request.text();
    if (body.length > 512) return json(request, env, { error: "Payload too large" }, 413);
    sessionId = JSON.parse(body)?.sessionId;
  } catch {
    return json(request, env, { error: "Invalid JSON" }, 400);
  }
  if (typeof sessionId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(sessionId)) {
    return json(request, env, { error: "Invalid session" }, 400);
  }

  const headers = corsHeaders(request, env);
  if (request.headers.get("Sec-GPC") === "1" || request.headers.get("DNT") === "1" || request.cf?.botManagement?.verifiedBot) {
    return new Response(null, { status: 204, headers });
  }

  const code = request.cf?.country?.toUpperCase() || "";
  const country = /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : "";
  const now = Math.floor(Date.now() / 1000);
  // These columns are shared with the original database. New records contain
  // only the temporary session key, country, and time needed to count visits.
  await env.DB.prepare(`
    INSERT OR IGNORE INTO visits (visited_at, visit_bucket, session_id, path, country_code)
    VALUES (?, ?, ?, 'index', ?)
  `).bind(now, Math.floor(now / 3600), sessionId, country).run();

  return new Response(null, { status: 204, headers });
}

function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return NaN;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() / 1000 : NaN;
}

function dateRange(search, today) {
  if (search.has("from") || search.has("to")) {
    const start = parseDate(search.get("from"));
    const lastDay = parseDate(search.get("to"));
    const days = (lastDay - start) / DAY + 1;
    if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS || lastDay > today) return null;
    return { range: "custom", start, lastDay, days };
  }
  const days = search.get("range") === "7d" ? 7 : 30;
  return { range: days === 7 ? "7d" : "30d", start: today - (days - 1) * DAY, lastDay: today, days };
}

async function summary(request, env) {
  const now = Math.floor(Date.now() / 1000);
  const today = Math.floor(now / DAY) * DAY;
  const period = dateRange(new URL(request.url).searchParams, today);
  if (!period) return json(request, env, { error: "Use a valid date range of up to 366 days, ending today or earlier." }, 400);
  const { range, start, lastDay, days } = period;
  const end = Math.min(now, lastDay + DAY - 1);
  const [lifetime, selected, last24h, locations, daily] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(DISTINCT session_id) AS visits, MIN(visited_at) AS firstVisit FROM visits"),
    env.DB.prepare("SELECT COUNT(DISTINCT session_id) AS visits FROM visits WHERE visited_at >= ? AND visited_at <= ?").bind(start, end),
    env.DB.prepare("SELECT COUNT(DISTINCT session_id) AS visits FROM visits WHERE visited_at >= ? AND visited_at <= ?").bind(now - DAY, now),
    env.DB.prepare(`
      SELECT UPPER(country_code) AS code, COUNT(DISTINCT session_id) AS visits
      FROM visits
      WHERE visited_at >= ? AND visited_at <= ? AND UPPER(country_code) GLOB '[A-Z][A-Z]'
        AND UPPER(country_code) <> 'XX'
      GROUP BY UPPER(country_code)
      ORDER BY visits DESC, code
    `).bind(start, end),
    env.DB.prepare(`
      SELECT CAST(visited_at / 86400 AS INTEGER) AS day, COUNT(DISTINCT session_id) AS visits
      FROM visits
      WHERE visited_at >= ? AND visited_at <= ?
      GROUP BY day
    `).bind(start, end),
  ]);

  const countries = locations.results || [];
  const countsByDay = new Map((daily.results || []).map(({ day, visits }) => [day, visits]));
  const totals = lifetime.results?.[0];
  return json(request, env, {
    range,
    summary: {
      allTimeVisits: Number(totals?.visits || 0),
      firstDate: totals?.firstVisit == null ? null : new Date(totals.firstVisit * 1000).toISOString().slice(0, 10),
      visits: Number(selected.results?.[0]?.visits || 0),
      last24h: Number(last24h.results?.[0]?.visits || 0),
      countries: countries.length,
    },
    countries,
    daily: Array.from({ length: days }, (_, index) => {
      const day = start / DAY + index;
      return {
        date: new Date(day * DAY * 1000).toISOString().slice(0, 10),
        visits: countsByDay.get(day) || 0,
      };
    }),
  });
}

export default {
  async fetch(request, env) {
    if (!env.DB) return json(request, env, { error: "Statistics unavailable" }, 503);
    const { pathname } = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    if (request.method === "GET" && pathname === "/health") return json(request, env, { ok: true });
    try {
      if (request.method === "POST" && pathname === "/collect") return await collectVisit(request, env);
      if (request.method === "GET" && pathname === "/summary") return await summary(request, env);
    } catch (error) {
      console.error("Reach request failed", error.message);
      return json(request, env, { error: "Statistics temporarily unavailable" }, 503);
    }
    return json(request, env, { error: "Not found" }, 404);
  },
};
