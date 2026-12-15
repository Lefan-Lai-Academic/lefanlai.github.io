const DAY = 86400;
const MAX_DAYS = 366;
const DEFAULT_ORIGINS = [
  "https://www.lefanlai.com",
  "https://lefanlai.com",
  "http://localhost:5173",
];
const SECTIONS = new Set(["index", "human", "ai", "space", "news", "work", "projects", "about", "contact", "traffic"]);
const DEVICES = new Set(["mobile", "tablet", "desktop"]);
const PAPER_ACTIONS = new Set(["pdf", "publication", "code"]);
const PROJECT_ACTIONS = new Set(["expand", "partner", "story", "funding"]);
const CONTACT_TARGETS = new Set(["email", "scholar", "linkedin", "github"]);

function isLabel(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
}

function isActivity(event) {
  if (!event || typeof event.id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(event.id)
    || !SECTIONS.has(event.section) || !DEVICES.has(event.device) || !isLabel(event.source)
    || (event.campaign !== "" && !isLabel(event.campaign))) return false;

  switch (event.kind) {
    case "view":
      return (event.previous === "" || event.previous === undefined || SECTIONS.has(event.previous))
        && event.previous !== event.section && event.target === undefined && event.action === undefined;
    case "paper":
      return isLabel(event.target) && PAPER_ACTIONS.has(event.action);
    case "project":
      return event.section === "projects" && isLabel(event.target) && PROJECT_ACTIONS.has(event.action);
    case "contact":
      return event.section === "contact" && CONTACT_TARGETS.has(event.target) && event.action === "click";
    default:
      return false;
  }
}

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

function approximateCoordinate(value, limit) {
  if (value == null || value === "") return null;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) && Math.abs(coordinate) <= limit
    ? Math.round(coordinate * 10) / 10
    : null;
}

async function collectVisit(request, env) {
  if (!isSiteOrigin(request, env)) return json(request, env, { error: "Origin not allowed" }, 403);
  if (Number(request.headers.get("Content-Length") || 0) > 512) {
    return json(request, env, { error: "Payload too large" }, 413);
  }

  let payload;
  try {
    const body = await request.text();
    if (body.length > 512) return json(request, env, { error: "Payload too large" }, 413);
    payload = JSON.parse(body);
  } catch {
    return json(request, env, { error: "Invalid JSON" }, 400);
  }
  const { sessionId, event } = payload || {};
  if (typeof sessionId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(sessionId)) {
    return json(request, env, { error: "Invalid session" }, 400);
  }

  const headers = corsHeaders(request, env);
  if (request.headers.get("Sec-GPC") === "1" || request.headers.get("DNT") === "1" || request.cf?.botManagement?.verifiedBot) {
    return new Response(null, { status: 204, headers });
  }
  if (event !== undefined && !isActivity(event)) return json(request, env, { error: "Invalid activity" }, 400);

  const geo = request.cf || {};
  const code = geo.country?.toUpperCase() || "";
  const country = /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : "";
  const latitude = approximateCoordinate(geo.latitude, 90);
  const longitude = approximateCoordinate(geo.longitude, 180);
  const city = country && latitude !== null && longitude !== null ? String(geo.city || "").trim().slice(0, 96) : "";
  const region = city ? String(geo.region || "").trim().slice(0, 96) : "";
  const now = Math.floor(Date.now() / 1000);
  const visit = env.DB.prepare(`
    INSERT OR IGNORE INTO visits (visited_at, visit_bucket, session_id, path, country_code, city, region, latitude, longitude)
    VALUES (?, ?, ?, 'index', ?, ?, ?, ?, ?)
  `).bind(now, Math.floor(now / 3600), sessionId, country, city, region, city ? latitude : null, city ? longitude : null);

  if (event) {
    // Activity is only accessible through the authenticated database console.
    const activity = env.DB.prepare(`
      INSERT OR IGNORE INTO site_events (
        event_id, session_id, recorded_at, kind, section, previous_section, target, action, source, campaign, device
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(event.id, sessionId, now, event.kind, event.section, event.kind === "view" ? event.previous || "" : "",
      event.target || "", event.action || "", event.source, event.campaign, event.device);
    await env.DB.batch([visit, activity]);
  } else {
    await visit.run();
  }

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
      WITH valid_origins AS (
        SELECT id, visited_at, session_id, UPPER(country_code) AS code,
          CASE WHEN latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
            THEN NULLIF(city, '') ELSE NULL END AS city,
          region, latitude, longitude
        FROM visits
        WHERE visited_at >= ? AND visited_at <= ? AND UPPER(country_code) GLOB '[A-Z][A-Z]'
          AND UPPER(country_code) <> 'XX'
      ),
      ranked AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY session_id ORDER BY city IS NULL, visited_at DESC, id DESC
        ) AS rank
        FROM valid_origins
      )
      SELECT code, city,
        CASE WHEN city IS NOT NULL THEN NULLIF(region, '') END AS area,
        CASE WHEN city IS NOT NULL THEN ROUND(AVG(latitude), 1) END AS latitude,
        CASE WHEN city IS NOT NULL THEN ROUND(AVG(longitude), 1) END AS longitude,
        COUNT(*) AS visits
      FROM ranked
      WHERE rank = 1
      GROUP BY code, city, area
      ORDER BY visits DESC, code, city, area
    `).bind(start, end),
    env.DB.prepare(`
      SELECT CAST(visited_at / 86400 AS INTEGER) AS day, COUNT(DISTINCT session_id) AS visits
      FROM visits
      WHERE visited_at >= ? AND visited_at <= ?
      GROUP BY day
    `).bind(start, end),
  ]);

  // Preserve the region even for visits with no city estimate.
  const origins = (locations.results || []).map((origin) => {
    if (origin.code !== "HK" && origin.code !== "TW") return origin;
    const regionName = origin.code === "HK" ? "hong kong" : "taiwan";
    const area = origin.area?.trim().toLowerCase() === regionName ? null : origin.area;
    return { ...origin, code: "CN", regionCode: origin.code, area };
  });
  const countryTotals = new Map();
  for (const { code, visits } of origins) {
    countryTotals.set(code, (countryTotals.get(code) || 0) + visits);
  }
  const countries = [...countryTotals].map(([code, visits]) => ({ code, visits }))
    .sort((left, right) => right.visits - left.visits || left.code.localeCompare(right.code));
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
    origins,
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
