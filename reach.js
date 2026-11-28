(() => {
  const dashboard = document.querySelector("[data-visitor-analytics]");
  if (!dashboard) return;

  const panel = dashboard.closest("[data-atlas-panel]");
  const endpoint = dashboard.dataset.visitorEndpoint;
  const map = dashboard.querySelector("[data-visitor-map]");
  const mapStage = map.parentElement;
  const card = dashboard.querySelector("[data-visitor-card]");
  const status = dashboard.querySelector("[data-visitor-status]");
  const origins = dashboard.querySelector("[data-visitor-origins]");
  const empty = dashboard.querySelector("[data-visitor-empty]");
  const selection = dashboard.querySelector("[data-visitor-selection]");
  const unmapped = dashboard.querySelector("[data-visitor-unmapped]");
  const trend = dashboard.querySelector("[data-visitor-trend]");
  const controls = [...dashboard.querySelectorAll("[data-visitor-range]")];
  const custom = dashboard.querySelector("[data-visitor-custom]");
  const dateForm = dashboard.querySelector("[data-visitor-date-form]");
  const startInput = dateForm.elements.namedItem("from");
  const endInput = dateForm.elements.namedItem("to");
  const dateError = dateForm.querySelector("[data-visitor-date-error]");
  const history = dashboard.querySelector("[data-visitor-history]");
  const formatNumber = new Intl.NumberFormat("en");
  const formatShare = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
  const formatDate = new Intl.DateTimeFormat("en-NZ", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
  const svgNamespace = "http://www.w3.org/2000/svg";
  const msPerDay = 86_400_000;

  let paths = new Map();
  let markerPositions = new Map();
  let markers;
  let mapProjection;
  let countryVisits = new Map();
  let visitOrigins = [];
  let periodVisits = 0;
  let mapTask;
  let rangeQuery = "range=30d";
  let displayedDates;
  let selectedOrigin = null;
  let request;
  let lastLoaded = 0;
  let summaryUnavailable = false;
  let mapUnavailable = false;

  function trafficAttribution() {
    const params = new URLSearchParams(location.search);
    const label = (value) => {
      const normalized = (value || "").trim().toLowerCase();
      return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized) ? normalized : "";
    };
    let host = "";
    try { host = new URL(document.referrer).hostname; } catch {}
    const knownSources = [
      [/^(.+\.)?google\.[a-z.]+$/, "google"],
      [/^(.+\.)?linkedin\.com$/, "linkedin"],
      [/^(.+\.)?github\.(com|io)$/, "github"],
      [/^(.+\.)?bing\.com$/, "bing"],
      [/^(.+\.)?auckland\.ac\.nz$/, "university"],
    ];
    const external = host && !["www.lefanlai.com", "lefanlai.com"].includes(host);
    return {
      source: label(params.get("utm_source")) || (external
        ? knownSources.find(([pattern]) => pattern.test(host))?.[1] || "other-site"
        : "direct-or-unknown"),
      campaign: label(params.get("utm_campaign")),
    };
  }

  async function startTracking() {
    if (!["www.lefanlai.com", "lefanlai.com"].includes(location.hostname)) return;
    if (navigator.globalPrivacyControl || navigator.doNotTrack === "1" || window.doNotTrack === "1") return;
    const preference = "lefan-analytics";
    try {
      const setting = new URLSearchParams(location.search).get("analytics");
      if (setting === "off" || setting === "on") localStorage.setItem(preference, setting);
      if (localStorage.getItem(preference) === "off" || setting === "off") return;
    } catch {}

    if (document.readyState === "loading") {
      await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }

    const site = dashboard.closest("[data-atlas-site]");
    if (!site) return;
    const panels = [...site.querySelectorAll("[data-atlas-panel]")];
    const key = "lefan-visit-session";
    const attribution = trafficAttribution();
    const device = matchMedia("(pointer: coarse)").matches
      ? (matchMedia("(max-width: 767px)").matches ? "mobile" : "tablet")
      : "desktop";
    let session;
    let section = "";
    try { session = JSON.parse(sessionStorage.getItem(key) || "null"); } catch {}

    const paperLinks = new Map();
    const linkKey = (link) => link.origin + link.pathname;
    site.querySelectorAll("[data-paper-key] a[data-visit-action]").forEach((link) => {
      paperLinks.set(linkKey(link), {
        kind: "paper", target: link.closest("[data-paper-key]").dataset.paperKey, action: link.dataset.visitAction,
      });
    });

    async function send(event) {
      try {
        const now = Date.now();
        if (!session?.id || now - session.seen >= 30 * 60 * 1000) {
          session = { id: crypto.randomUUID(), ...attribution };
          delete event.previous;
        }
        session.seen = now;
        session.source ||= attribution.source;
        session.campaign ??= attribution.campaign;
        try { sessionStorage.setItem(key, JSON.stringify(session)); } catch {}
        await fetch(endpoint + "/collect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: session.id,
            event: { ...event, id: crypto.randomUUID(), device, source: session.source, campaign: session.campaign },
          }),
          credentials: "omit",
          referrerPolicy: "no-referrer",
          keepalive: true,
        });
      } catch {
        // Missing analytics must never interrupt normal navigation.
      }
    }

    function trackSection() {
      const current = panels.find((entry) => !entry.hidden)?.dataset.atlasPanel;
      if (!current || current === section) return;
      const previous = section;
      section = current;
      return send({ kind: "view", section, previous });
    }

    const observer = new MutationObserver(trackSection);
    panels.forEach((entry) => observer.observe(entry, { attributes: true, attributeFilter: ["hidden"] }));

    function trackAction(event) {
      const element = event.target instanceof Element
        ? event.target.closest("a[href], button[data-project-open]")
        : null;
      const current = element?.closest("[data-atlas-panel]");
      if (!event.isTrusted || !element || !current || current.hidden) return;

      const { projectOpen, visitProject, visitAction, letterLink } = element.dataset;
      const activity = projectOpen ? { kind: "project", target: projectOpen, action: "expand" }
        : visitProject ? { kind: "project", target: visitProject, action: visitAction }
        : letterLink ? { kind: "contact", target: letterLink, action: "click" }
        : paperLinks.get(linkKey(element));
      if (activity) void send({ ...activity, section: current.dataset.atlasPanel });
    }
    site.addEventListener("click", trackAction, { capture: true });
    site.addEventListener("auxclick", (event) => {
      if (event.button === 1) trackAction(event);
    }, { capture: true });
    await trackSection();
  }

  const recording = startTracking();

  function showStatus() {
    status.hidden = !summaryUnavailable && !mapUnavailable;
    status.textContent = summaryUnavailable
      ? "Visit statistics are temporarily unavailable."
      : mapUnavailable ? "The map could not load. Visit totals and origins are still available." : "";
  }

  function svg(tag, attributes) {
    const element = document.createElementNS(svgNamespace, tag);
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
    return element;
  }

  function visitLabel(code, visits) {
    return countryNames.of(code) + " · " + visitCountLabel(visits);
  }

  function visitCountLabel(visits) {
    return formatNumber.format(visits) + (visits === 1 ? " visit" : " visits");
  }

  function positionCard() {
    if (card.hidden) return;
    const stage = mapStage.getBoundingClientRect();
    if (!stage.width || !stage.height) return;
    const dot = selectedOrigin.dot.getBoundingClientRect();
    const x = dot.left + dot.width / 2 - stage.left;
    const y = dot.top + dot.height / 2 - stage.top;
    const padding = 8;
    const gap = 10;
    const leftEdge = x - dot.width / 2 - gap;
    const right = x + dot.width / 2 + gap;
    const space = Math.max(leftEdge, stage.width - right) - padding;
    card.style.maxWidth = Math.max(120, Math.floor(space)) + "px";
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const left = leftEdge - width;
    const maxLeft = stage.width - width - padding;
    let cardLeft = right <= maxLeft ? right : left;
    let cardTop = y - height / 2;
    if (cardLeft < padding) {
      cardLeft = x - width / 2;
      const above = y - dot.height / 2 - gap - height;
      cardTop = above >= padding ? above : y + dot.height / 2 + gap;
    }
    card.style.left = Math.max(padding, Math.min(maxLeft, cardLeft)) + "px";
    card.style.top = Math.max(padding, Math.min(stage.height - height - padding, cardTop)) + "px";
  }

  function showSelectedCard() {
    card.hidden = !selectedOrigin?.dot;
    if (card.hidden) return;
    const { name, place, visits } = selectedOrigin;
    const share = visits / periodVisits;
    card.querySelector("[data-visitor-card-name]").textContent = name;
    card.querySelector("[data-visitor-card-place]").textContent = place;
    card.querySelector("[data-visitor-card-count]").textContent = visitCountLabel(visits);
    card.querySelector("[data-visitor-card-share]").textContent = periodVisits > 0
      ? (share < 0.001 ? "<0.1%" : formatShare.format(share)) + " of visits"
      : "";
    positionCard();
  }

  function setSelection(origin = null) {
    selectedOrigin = origin?.key === selectedOrigin?.key ? null : origin;
    selection.textContent = selectedOrigin?.allCities ? selectedOrigin.label : "";
    const selectedCountry = selectedOrigin?.code;
    paths.forEach((path, iso) => path.toggleAttribute("data-selected", iso === selectedCountry));
    markers?.querySelectorAll("[data-visitor-marker]").forEach((marker) => {
      const expanded = marker.dataset.visitorMarker === selectedOrigin?.key;
      const active = selectedOrigin?.allCities
        ? marker.dataset.country === selectedCountry
        : expanded;
      marker.setAttribute("aria-pressed", String(active));
      marker.setAttribute("aria-expanded", String(expanded));
    });
    origins.querySelectorAll("button").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.country === selectedCountry));
    });
    showSelectedCard();
  }

  function selectCountry(code) {
    const visits = countryVisits.get(code);
    if (visits) setSelection({ code, key: "country:" + code, label: visitLabel(code, visits), allCities: true });
  }

  function markerPosition(anchor, radius, placed) {
    const available = ([x, y]) => placed.every(({ point, radius: other }) =>
      Math.hypot(x - point[0], y - point[1]) >= radius + other);
    if (available(anchor)) return anchor;

    const { width, height } = map.viewBox.baseVal;
    for (let distance = 12; distance <= 84; distance += 12) {
      for (let index = 0; index < 12; index++) {
        const angle = index * Math.PI / 6;
        const point = [anchor[0] + Math.cos(angle) * distance, anchor[1] + Math.sin(angle) * distance];
        const [x, y] = point;
        if (x >= radius && x <= width - radius && y >= radius && y <= height - radius && available(point)) {
          return point;
        }
      }
    }
    return anchor;
  }

  function renderMarkers() {
    if (!markers) return;
    const fragment = document.createDocumentFragment();
    const leaders = svg("g", { "aria-hidden": "true" });
    const placed = [];
    const locations = [...visitOrigins].sort((left, right) => Number(Boolean(right.city)) - Number(Boolean(left.city)) || right.visits - left.visits);
    let displayed = 0;
    for (const { code, city, area, latitude, longitude, visits } of locations) {
      const cityPoint = city && Number.isFinite(latitude) && Number.isFinite(longitude);
      const anchor = cityPoint ? mapProjection([longitude, latitude]) : markerPositions.get(code);
      if (!anchor) continue;
      const key = JSON.stringify([code, city || "", area || ""]);
      const areaLabel = area && area !== city ? area + ", " : "";
      const label = cityPoint
        ? city + ", " + areaLabel + visitLabel(code, visits)
        : visitLabel(code, visits) + " (country only)";
      // Grow marker area with traffic while keeping busy locations from covering the map.
      const relativeArea = visits / (1 + (visits - 1) / 16);
      const dotRadius = 4 * Math.sqrt(relativeArea);
      const hitRadius = Math.max(19, dotRadius + 5);
      const point = markerPosition(anchor, hitRadius, placed);
      placed.push({ point, radius: hitRadius });
      if (point !== anchor) {
        leaders.append(svg("line", {
          class: "visitor-marker-leader",
          x1: anchor[0], y1: anchor[1], x2: point[0], y2: point[1],
        }));
      }
      const marker = svg("g", {
        class: "visitor-marker",
        transform: "translate(" + point.join(" ") + ")",
        tabindex: "0",
        role: "button",
        "aria-label": label,
        "aria-pressed": String(Boolean(selectedOrigin?.key === key || (selectedOrigin?.allCities && selectedOrigin.code === code))),
        "aria-controls": card.id,
        "aria-expanded": String(selectedOrigin?.key === key),
        "data-visitor-marker": key,
        "data-country": code,
        "data-visit-count": visits,
      });
      marker.toggleAttribute("data-country-only", !cityPoint);
      const tooltip = svg("title", {});
      tooltip.textContent = label;
      const dot = svg("circle", { class: "visitor-marker-dot", r: dotRadius });
      const country = countryNames.of(code);
      const origin = {
        code, key, visits, dot,
        name: cityPoint ? city : country,
        place: cityPoint ? country : "Country estimate",
      };
      marker.append(
        tooltip,
        svg("circle", { class: "visitor-marker-hit", r: hitRadius }),
        svg("circle", { class: "visitor-marker-halo", r: dotRadius + 2.5 }),
        dot,
      );
      marker.addEventListener("click", () => setSelection(origin));
      marker.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setSelection(origin);
        }
      });
      fragment.append(marker);
      displayed += visits;
    }
    markers.replaceChildren(leaders, fragment);
    const missing = Math.max(0, periodVisits - displayed);
    unmapped.hidden = missing === 0;
    unmapped.textContent = missing === 1 ? " One visit has no estimated location."
      : missing > 1 ? " " + formatNumber.format(missing) + " visits have no estimated location." : "";
  }

  function updateMap() {
    const maximum = Math.max(1, ...countryVisits.values());
    paths.forEach((path, code) => {
      const count = countryVisits.get(code) || 0;
      path.toggleAttribute("data-has-visits", count > 0);
      path.style.setProperty("--visitor-strength", (12 + 32 * Math.sqrt(count / maximum)).toFixed(1) + "%");
      const tooltip = path.firstElementChild;
      tooltip.textContent = count
        ? visitLabel(code, count)
        : path.dataset.name;
    });
    renderMarkers();
  }

  async function loadMapAsset(file) {
    const response = await fetch("assets/" + file);
    if (!response.ok) throw new Error("Map asset unavailable");
    return response.json();
  }

  async function loadMap() {
    const [world, codes, coordinates] = await Promise.all([
      loadMapAsset("world-countries-110m.json"),
      loadMapAsset("world-country-codes.json"),
      loadMapAsset("world-country-points.json").catch(() => ({})),
    ]);
    const { d3, topojson } = window;
    const countries = topojson.feature(world, world.objects.countries);
    countries.features = countries.features.filter((country) => country.properties.name !== "Antarctica");
    const projection = d3.geoNaturalEarth1().fitExtent([[18, 18], [942, 431]], countries);
    mapProjection = projection;
    const outline = d3.geoPath(projection);
    const geography = svg("g", { "aria-hidden": "true" });
    geography.append(svg("path", { class: "visitor-gridline", d: outline(d3.geoGraticule10()) }));
    markerPositions = new Map();
    for (const [code, coordinate] of Object.entries(coordinates)) {
      if (code !== "AQ" && Array.isArray(coordinate) && coordinate.length === 2 && coordinate.every(Number.isFinite)) {
        markerPositions.set(code, projection(coordinate));
      }
    }
    paths = new Map();
    for (const country of countries.features) {
      const code = codes[String(country.id).padStart(3, "0")];
      const path = svg("path", { class: "visitor-country", d: outline(country) });
      path.dataset.name = country.properties.name;
      const tooltip = svg("title", {});
      tooltip.textContent = country.properties.name;
      path.append(tooltip);
      if (code) {
        paths.set(code, path);
        if (!markerPositions.has(code)) {
          const center = outline.centroid(country);
          if (center.every(Number.isFinite)) markerPositions.set(code, center);
        }
        path.addEventListener("click", () => {
          selectCountry(code);
        });
      }
      geography.append(path);
    }
    markers = svg("g", { "aria-label": "Visit origins" });
    map.replaceChildren(geography, markers);
    updateMap();
    if (selectedOrigin) {
      paths.get(selectedOrigin.code)?.setAttribute("data-selected", "");
    }
  }

  function renderOrigins(rows) {
    const fragment = document.createDocumentFragment();
    rows.slice(0, 8).forEach(({ code, visits }) => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      const name = document.createElement("span");
      const count = document.createElement("strong");
      button.type = "button";
      button.dataset.country = code;
      button.setAttribute("aria-pressed", "false");
      name.textContent = countryNames.of(code);
      count.textContent = formatNumber.format(visits);
      button.append(name, count);
      button.addEventListener("click", () => selectCountry(code));
      row.append(button);
      fragment.append(row);
    });
    origins.replaceChildren(fragment);
    empty.hidden = rows.length > 0;
  }

  function renderTrend(days) {
    const bars = trend.querySelector("[data-visitor-bars]");
    const scroll = bars.parentElement;
    const scrollable = days.length > 60;
    scroll.tabIndex = scrollable ? 0 : -1;
    scroll.scrollLeft = 0;
    bars.style.setProperty("--visitor-chart-width", scrollable ? (days.length * 10) + "px" : "0px");
    const highest = Math.max(1, ...days.map((day) => day.visits));
    bars.replaceChildren(...days.map(({ date, visits }) => {
      const bar = document.createElement("span");
      const label = formatDate.format(new Date(date + "T00:00:00Z")) + " · " + formatNumber.format(visits) + (visits === 1 ? " visit" : " visits");
      bar.role = "listitem";
      bar.title = label;
      bar.setAttribute("aria-label", label);
      bar.style.setProperty("--visitor-bar-height", (visits / highest * 100).toFixed(1) + "%");
      bar.toggleAttribute("data-empty", visits === 0);
      return bar;
    }));
    for (const [selector, day] of [["[data-visitor-first]", days[0]], ["[data-visitor-last]", days.at(-1)]]) {
      const time = trend.querySelector(selector);
      time.dateTime = day.date;
      time.textContent = formatDate.format(new Date(day.date + "T00:00:00Z"));
    }
    trend.hidden = false;
  }

  function renderSummary(data) {
    const stats = {
      "[data-visitor-all-time]": data.summary.allTimeVisits,
      "[data-visitor-total]": data.summary.visits,
      "[data-visitor-count]": data.summary.countries,
      "[data-visitor-today]": data.summary.last24h,
    };
    Object.entries(stats).forEach(([selector, value]) => {
      dashboard.querySelector(selector).textContent = Number.isFinite(value) ? formatNumber.format(value) : "—";
    });
    const { firstDate } = data.summary;
    history.hidden = !firstDate;
    if (firstDate) {
      const time = history.querySelector("time");
      time.dateTime = firstDate;
      time.textContent = formatDate.format(new Date(firstDate + "T00:00:00Z"));
    }
    displayedDates = { from: data.daily[0].date, to: data.daily.at(-1).date };
    const rows = data.countries.filter(({ code, visits }) => /^[A-Z]{2}$/.test(code) && visits > 0);
    countryVisits = new Map(rows.map(({ code, visits }) => [code, visits]));
    visitOrigins = Array.isArray(data.origins) ? data.origins.filter(({ code, visits }) => /^[A-Z]{2}$/.test(code) && Number.isSafeInteger(visits) && visits > 0) : rows;
    periodVisits = data.summary.visits;
    setSelection();
    renderOrigins(rows);
    renderTrend(data.daily);
    updateMap();
  }

  async function refresh() {
    if (panel.hidden) return;
    mapTask ||= loadMap().then(() => {
      mapUnavailable = false;
      showStatus();
    }).catch(() => {
      mapUnavailable = true;
      mapTask = undefined;
      showStatus();
    });
    if (Date.now() - lastLoaded < 60_000 || request) return;

    const current = new AbortController();
    const query = rangeQuery;
    request = current;
    dashboard.setAttribute("aria-busy", "true");
    try {
      // Record an arriving reader before attempting to include them in the totals.
      await Promise.race([recording, new Promise((resolve) => setTimeout(resolve, 1000))]);
      const response = await fetch(endpoint + "/summary?" + query, {
        signal: current.signal, credentials: "omit", referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error("Summary unavailable");
      const data = await response.json();
      if (!data.summary || typeof data.summary.visits !== "number" || !Array.isArray(data.countries) ||
          !Array.isArray(data.daily) || !data.daily.length) throw new Error("Invalid summary");
      if (!current.signal.aborted) {
        renderSummary(data);
        lastLoaded = Date.now();
        summaryUnavailable = false;
      }
    } catch {
      if (!current.signal.aborted) summaryUnavailable = true;
    } finally {
      if (request === current) {
        request = undefined;
        dashboard.removeAttribute("aria-busy");
        showStatus();
      }
    }
  }

  function selectRange(params) {
    const nextQuery = new URLSearchParams(params).toString();
    if (nextQuery === rangeQuery && (request || !summaryUnavailable)) return;
    rangeQuery = nextQuery;
    lastLoaded = 0;
    request?.abort();
    request = undefined;
    countryVisits.clear();
    visitOrigins = [];
    periodVisits = 0;
    setSelection();
    origins.replaceChildren();
    empty.hidden = true;
    trend.hidden = true;
    dashboard.querySelectorAll("[data-visitor-total], [data-visitor-count]").forEach((total) => { total.textContent = "—"; });
    updateMap();
    controls.forEach((control) => control.setAttribute("aria-pressed", String(control.dataset.visitorRange === params.range)));
    custom.toggleAttribute("data-applied", !params.range);
    refresh();
  }

  function setDateFormOpen(open) {
    custom.setAttribute("aria-expanded", String(open));
    dateForm.hidden = !open;
    dateError.hidden = true;
    if (!open) return;
    const today = new Date().toISOString().slice(0, 10);
    startInput.max = today;
    endInput.max = today;
    if (!custom.hasAttribute("data-applied")) {
      startInput.value = displayedDates?.from || new Date(Date.now() - 29 * msPerDay).toISOString().slice(0, 10);
      endInput.value = displayedDates?.to || today;
    }
  }

  controls.forEach((button) => button.addEventListener("click", () => {
    setDateFormOpen(false);
    selectRange({ range: button.dataset.visitorRange });
  }));
  custom.addEventListener("click", () => setDateFormOpen(dateForm.hidden));
  dateForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const from = startInput.value;
    const to = endInput.value;
    const days = (Date.parse(to) - Date.parse(from)) / msPerDay + 1;
    const message = days < 1
      ? "Choose an end date on or after the start date."
      : days > 366 ? "Choose a period of 366 days or fewer." : "";
    dateError.textContent = message;
    dateError.hidden = !message;
    if (!message) selectRange({ from, to });
  });
  new MutationObserver(refresh).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  new ResizeObserver(positionCard).observe(mapStage);
  function closeCard() {
    const trigger = selectedOrigin?.dot?.parentElement;
    setSelection();
    trigger?.focus();
  }
  card.querySelector("[data-visitor-card-close]").addEventListener("click", closeCard);
  dashboard.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !card.hidden) {
      event.preventDefault();
      closeCard();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (card.hidden || !(event.target instanceof Element)) return;
    if (!card.contains(event.target) && !event.target.closest("[data-visitor-marker]")) setSelection();
  });
  refresh();
})();
