(() => {
  const dashboard = document.querySelector("[data-visitor-analytics]");
  if (!dashboard) return;

  const panel = dashboard.closest("[data-atlas-panel]");
  const endpoint = dashboard.dataset.visitorEndpoint;
  const map = dashboard.querySelector("[data-visitor-map]");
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

  async function recordVisit() {
    if (!["www.lefanlai.com", "lefanlai.com"].includes(location.hostname)) return;
    if (navigator.globalPrivacyControl || navigator.doNotTrack === "1" || window.doNotTrack === "1") return;

    try {
      const key = "lefan-visit-session";
      const now = Date.now();
      let previous;
      try { previous = JSON.parse(sessionStorage.getItem(key) || "null"); } catch {}
      const sessionId = previous?.id && now - previous.seen < 30 * 60 * 1000
        ? previous.id
        : crypto.randomUUID();
      try { sessionStorage.setItem(key, JSON.stringify({ id: sessionId, seen: now })); } catch {}
      await fetch(endpoint + "/collect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        keepalive: true,
      });
    } catch {
      // Missing analytics must never interrupt normal navigation.
    }
  }

  const recording = recordVisit();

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
    return countryNames.of(code) + " · " + formatNumber.format(visits) + (visits === 1 ? " visit" : " visits");
  }

  function setSelection(origin = null) {
    selectedOrigin = origin?.key === selectedOrigin?.key ? null : origin;
    selection.textContent = selectedOrigin?.label || "";
    const selectedCountry = selectedOrigin?.code;
    paths.forEach((path, iso) => path.toggleAttribute("data-selected", iso === selectedCountry));
    markers?.querySelectorAll("[data-visitor-marker]").forEach((marker) => {
      const active = selectedOrigin?.allCities
        ? marker.dataset.country === selectedCountry
        : marker.dataset.visitorMarker === selectedOrigin?.key;
      marker.setAttribute("aria-pressed", String(active));
    });
    origins.querySelectorAll("button").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.country === selectedCountry));
    });
  }

  function selectCountry(code) {
    const visits = countryVisits.get(code);
    if (visits) setSelection({ code, key: "country:" + code, label: visitLabel(code, visits), allCities: true });
  }

  function dotPattern(visits) {
    const spacing = Math.min(12, 54 / Math.sqrt(visits));
    const radius = Math.min(5, spacing * 0.42);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const dots = [];
    for (let index = 0; index < visits; index++) {
      const distance = spacing * Math.sqrt(index);
      const x = Math.cos(index * goldenAngle) * distance;
      const y = (Math.sin(index * goldenAngle) * distance).toFixed(2);
      const size = radius.toFixed(2);
      dots.push("M" + (x - radius).toFixed(2) + "," + y
        + "a" + size + "," + size + " 0 1,0 " + (radius * 2).toFixed(2) + ",0"
        + "a" + size + "," + size + " 0 1,0 " + (-radius * 2).toFixed(2) + ",0Z");
    }
    return { path: dots.join(""), radius: spacing * Math.sqrt(visits - 1) + radius };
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
      const origin = { code, key, label };
      const pattern = dotPattern(visits);
      const radius = Math.max(19, pattern.radius + 5);
      const point = markerPosition(anchor, radius, placed);
      placed.push({ point, radius });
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
        "data-visitor-marker": key,
        "data-country": code,
        "data-visit-count": visits,
      });
      marker.toggleAttribute("data-country-only", !cityPoint);
      const tooltip = svg("title", {});
      tooltip.textContent = label;
      marker.append(
        tooltip,
        svg("circle", { class: "visitor-marker-hit", r: radius }),
        svg("circle", { class: "visitor-marker-halo", r: pattern.radius + 4 }),
        svg("path", { class: "visitor-marker-dot", d: pattern.path }),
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
  refresh();
})();
