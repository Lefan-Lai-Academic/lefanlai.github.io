(() => {
  const dashboard = document.querySelector("[data-visitor-analytics]");
  if (!dashboard) return;

  const panel = dashboard.closest("[data-atlas-panel]");
  const endpoint = dashboard.dataset.visitorEndpoint;
  const map = dashboard.querySelector("[data-visitor-map]");
  const mapStage = map.parentElement;
  const mapControls = dashboard.querySelector("[data-visitor-map-controls]");
  const zoomIn = mapControls.querySelector("[data-visitor-zoom-in]");
  const zoomOut = mapControls.querySelector("[data-visitor-zoom-out]");
  const card = dashboard.querySelector("[data-visitor-card]");
  const status = dashboard.querySelector("[data-visitor-status]");
  const origins = dashboard.querySelector("[data-visitor-origins]");
  const originsToggle = dashboard.querySelector("[data-visitor-origins-toggle]");
  const countryOnlyKey = dashboard.querySelector("[data-visitor-country-key]");
  const empty = dashboard.querySelector("[data-visitor-empty]");
  const unmapped = dashboard.querySelector("[data-visitor-unmapped]");
  const trend = dashboard.querySelector("[data-visitor-trend]");
  const bars = trend.querySelector("[data-visitor-bars]");
  const chartScroll = bars.parentElement;
  const dayTooltip = trend.querySelector("[data-visitor-day-tooltip]");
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
  const chinaRegions = new Map([["HK", "Hong Kong"], ["TW", "Taiwan"]]);
  const topOriginsLimit = 8;
  const msPerDay = 86_400_000;
  // Put the map seam in the Pacific so New Zealand's dots have room on narrow screens.
  const worldBounds = [[-165, -60], [195, 79]];
  const worldPadding = 12;
  const worldWidthAtZoomZero = 512;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  let worldMap;
  let Marker;
  let countryPositions = {};
  let mapMarkers = [];
  let visitOrigins = [];
  let periodVisits = 0;
  let mapTask;
  let rangeQuery = "range=30d";
  let displayedDates;
  let expandedCountry = null;
  let selectedOrigin = null;
  let selectedPin;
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

  function originName(code) {
    const region = chinaRegions.get(code);
    return region ? "China (" + region + ")" : countryNames.of(code);
  }

  function visitLabel(code, visits) {
    return originName(code) + " · " + visitCountLabel(visits);
  }

  function locationScope(code) {
    return chinaRegions.has(code) ? "Region" : "Country";
  }

  function visitCountLabel(visits) {
    return formatNumber.format(visits) + (visits === 1 ? " visit" : " visits");
  }

  function locationKey({ code, city, area }) {
    return JSON.stringify([code, city || "", area || ""]);
  }

  function reportingOrigins(locations) {
    const grouped = new Map();
    for (const location of locations) {
      const { code, area, visits } = location;
      if (!/^[A-Z]{2}$/.test(code) || !Number.isSafeInteger(visits) || visits <= 0) continue;
      const reportingCode = code === "CN" && chinaRegions.has(location.regionCode) ? location.regionCode : code;
      const region = chinaRegions.get(reportingCode);
      const reportingArea = region && area?.trim().toLowerCase() === region.toLowerCase() ? null : area;
      const origin = { ...location, code: reportingCode, area: reportingArea };
      const key = locationKey(origin);
      const previous = grouped.get(key);
      if (previous) previous.visits += visits;
      else grouped.set(key, origin);
    }
    return [...grouped.values()];
  }

  function positionCard() {
    if (card.hidden || !selectedPin) return;
    const stage = mapStage.getBoundingClientRect();
    if (!stage.width || !stage.height) return;
    const dot = selectedPin.getElement().firstElementChild.getBoundingClientRect();
    const x = dot.left + dot.width / 2 - stage.left;
    const y = dot.top + dot.height / 2 - stage.top;
    const inView = x >= 0 && x <= stage.width && y >= 0 && y <= stage.height;
    card.style.visibility = inView ? "" : "hidden";
    if (!inView) return;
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
    const maxTop = stage.height - height - padding;
    cardLeft = Math.max(padding, Math.min(maxLeft, cardLeft));
    cardTop = Math.max(padding, Math.min(maxTop, cardTop));
    if (!mapControls.hidden) {
      const controls = mapControls.getBoundingClientRect();
      const controlsLeft = controls.left - stage.left;
      const controlsRight = controls.right - stage.left;
      const controlsBottom = controls.bottom - stage.top;
      if (cardLeft < controlsRight + gap && cardLeft + width > controlsLeft - gap && cardTop < controlsBottom + gap) {
        const below = controlsBottom + gap;
        if (below <= maxTop) cardTop = below;
        else cardLeft = Math.max(padding, controlsLeft - width - gap);
      }
    }
    card.style.left = cardLeft + "px";
    card.style.top = cardTop + "px";
  }

  function showSelectedCard() {
    card.hidden = !selectedPin || selectedPin.getElement() !== selectedOrigin?.trigger;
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
    selectedOrigin = origin;
    updateSelection();
  }

  function updateSelection() {
    selectedPin = mapMarkers.find((pin) => {
      const marker = pin.getElement();
      return selectedOrigin?.allCities
        ? marker.dataset.country === selectedOrigin.code
        : marker.dataset.visitorMarker === selectedOrigin?.key;
    });
    mapMarkers.forEach((pin) => {
      const marker = pin.getElement();
      const selected = marker.dataset.visitorMarker === selectedOrigin?.key;
      const active = selectedOrigin?.allCities
        ? marker.dataset.country === selectedOrigin.code
        : selected;
      marker.toggleAttribute("data-origin-selected", selected);
      marker.setAttribute("aria-pressed", String(active));
      marker.setAttribute("aria-expanded", String(marker === selectedOrigin?.trigger));
    });
    origins.querySelectorAll("button[data-country]").forEach((button) => {
      const expanded = button.dataset.country === expandedCountry;
      button.setAttribute("aria-expanded", String(expanded));
      button.parentElement.querySelector(".visitor-origin-cities").hidden = !expanded;
    });
    origins.querySelectorAll("button[data-visitor-location]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.visitorLocation === selectedOrigin?.key));
    });
    showSelectedCard();
  }

  function revealSelectedPin() {
    if (!selectedPin) return;
    const stage = mapStage.getBoundingClientRect();
    const dot = selectedPin.getElement().firstElementChild.getBoundingClientRect();
    const x = dot.left + dot.width / 2;
    const y = dot.top + dot.height / 2;
    if (x < stage.left || x > stage.right || y < stage.top || y > stage.bottom) {
      worldMap.easeTo({ center: selectedPin.getLngLat(), duration: reducedMotion.matches ? 0 : 300 });
    }
  }

  function selectCountry(code) {
    expandedCountry = expandedCountry === code ? null : code;
    setSelection(expandedCountry ? { code, allCities: true } : null);
    revealSelectedPin();
  }

  function selectLocation(location, trigger) {
    const { code, city, area, visits } = location;
    const key = locationKey(location);
    const country = originName(code);
    expandedCountry = code;
    const sameSelection = key === selectedOrigin?.key && trigger === selectedOrigin.trigger;
    setSelection(sameSelection ? null : {
      code, key, trigger, visits,
      name: city || country,
      place: city ? (area && area !== city ? area + ", " + country : country) : locationScope(code) + " estimate",
    });
    if (origins.contains(trigger)) revealSelectedPin();
  }

  function renderMarkers() {
    if (!worldMap) return;
    mapMarkers.forEach((pin) => pin.remove());
    mapMarkers = [];
    const locations = [...visitOrigins].sort((left, right) => Number(Boolean(right.city)) - Number(Boolean(left.city)) || right.visits - left.visits);
    let displayed = 0;
    for (const location of locations) {
      const { code, city, area, latitude, longitude, visits } = location;
      const cityPoint = city && Number.isFinite(latitude) && Number.isFinite(longitude);
      const coordinates = cityPoint ? [longitude, latitude] : countryPositions[code];
      if (!Array.isArray(coordinates) || coordinates.length !== 2 || !coordinates.every(Number.isFinite)) continue;
      const areaLabel = area && area !== city ? area + ", " : "";
      const label = cityPoint
        ? city + ", " + areaLabel + visitLabel(code, visits)
        : visitLabel(code, visits) + " (" + locationScope(code).toLowerCase() + " only)";
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "visitor-marker";
      marker.title = label;
      marker.dataset.visitorMarker = locationKey(location);
      marker.dataset.country = code;
      marker.dataset.visitCount = visits;
      marker.setAttribute("aria-label", label);
      marker.setAttribute("aria-controls", card.id);
      marker.toggleAttribute("data-country-only", !cityPoint);
      const dot = document.createElement("span");
      dot.className = "visitor-marker-dot";
      dot.setAttribute("aria-hidden", "true");
      marker.append(dot);
      marker.addEventListener("click", () => selectLocation(location, marker));
      mapMarkers.push(new Marker({ element: marker }).setLngLat(coordinates).addTo(worldMap));
      displayed += visits;
    }
    countryOnlyKey.hidden = !mapMarkers.some((pin) => pin.getElement().hasAttribute("data-country-only"));
    const missing = Math.max(0, periodVisits - displayed);
    unmapped.hidden = missing === 0;
    unmapped.textContent = missing === 1 ? " One visit has no estimated location."
      : missing > 1 ? " " + formatNumber.format(missing) + " visits have no estimated location." : "";
    updateSelection();
    updateVisibleMarkers();
  }

  function updateVisibleMarkers() {
    const { clientWidth, clientHeight } = map;
    if (!clientWidth || !clientHeight) return;
    mapMarkers.forEach((pin) => {
      const { x, y } = worldMap.project(pin.getLngLat());
      const visible = x >= 0 && x <= clientWidth && y >= 0 && y <= clientHeight;
      pin.getElement().tabIndex = visible ? 0 : -1;
    });
  }

  function updateZoomControls() {
    zoomIn.disabled = worldMap.getZoom() >= worldMap.getMaxZoom();
    zoomOut.disabled = worldMap.getZoom() <= worldMap.getMinZoom(true) + 0.01;
  }

  function minimumOverviewZoom() {
    return Math.max(-2, Math.log2(map.clientWidth / worldWidthAtZoomZero));
  }

  function syncOverviewZoom() {
    if (!map.clientWidth) return;
    const minimum = minimumOverviewZoom();
    if (minimum === worldMap.getMinZoom()) return;
    const atOverview = worldMap.getZoom() <= worldMap.getMinZoom(true) + 0.01;
    worldMap.setMinZoom(minimum);
    if (atOverview && worldMap.getZoom() > minimum) worldMap.setZoom(minimum);
  }

  function changeZoom(step) {
    if (!worldMap) return;
    const zoom = worldMap.getZoom() + step;
    const duration = reducedMotion.matches ? 0 : 260;
    if (step < 0 && zoom <= worldMap.getMinZoom(true) + 0.01) {
      setSelection();
      worldMap.fitBounds(worldBounds, { padding: worldPadding, duration });
      return;
    }
    worldMap.easeTo({
      zoom,
      center: selectedPin?.getLngLat() || worldMap.getCenter(),
      duration,
    });
  }

  function greenBasemap(_previous, style) {
    const palette = {
      background: { "background-color": "#52786c" },
      water: { "fill-color": "#1b3932" },
    };
    return {
      ...style,
      layers: style.layers
        .filter(({ id, type }) => (id === "background" && type === "background") || (id === "water" && type === "fill"))
        .map((layer) => ({ ...layer, paint: { ...layer.paint, ...palette[layer.id] } })),
    };
  }

  async function loadMap() {
    const [library, coordinates] = await Promise.all([
      import("./assets/maplibre-6.18.0/maplibre-gl.mjs"),
      fetch("assets/world-country-points.json").then((response) => response.json()).catch(() => ({})),
    ]);
    const instance = new library.Map({
      container: map,
      style: "https://tiles.openfreemap.org/styles/positron",
      transformStyle: greenBasemap,
      bounds: worldBounds,
      fitBoundsOptions: { padding: worldPadding },
      minZoom: minimumOverviewZoom(),
      maxZoom: 9,
      maxPitch: 0,
      dragPan: true,
      dragRotate: false,
      touchZoomRotate: true,
      touchPitch: false,
      scrollZoom: true,
      cooperativeGestures: false,
      renderWorldCopies: true,
      attributionControl: false,
    });
    instance.touchZoomRotate.disableRotation();
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Basemap load timed out")), 18_000);
        instance.once("load", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } catch (error) {
      instance.remove();
      throw error;
    }
    worldMap = instance;
    countryPositions = coordinates || {};
    Marker = library.Marker;
    syncOverviewZoom();
    renderMarkers();
    worldMap.on("move", positionCard);
    worldMap.on("moveend", updateVisibleMarkers);
    worldMap.on("zoomend", updateZoomControls);
    worldMap.on("resize", () => {
      syncOverviewZoom();
      updateZoomControls();
      updateVisibleMarkers();
    });
    mapControls.hidden = false;
    updateZoomControls();
    revealSelectedPin();
  }

  function updateOriginsVisibility(showAll = originsToggle.getAttribute("aria-expanded") === "true") {
    const rows = [...origins.children];
    rows.slice(topOriginsLimit).forEach((row) => { row.hidden = !showAll; });
    originsToggle.hidden = rows.length <= topOriginsLimit;
    originsToggle.setAttribute("aria-expanded", String(showAll));
    originsToggle.textContent = showAll
      ? "Show top " + topOriginsLimit
      : "Show all " + formatNumber.format(rows.length);
  }

  function renderOrigins(rows) {
    const fragment = document.createDocumentFragment();
    rows.forEach(({ code, visits }) => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      const name = document.createElement("span");
      const count = document.createElement("strong");
      const cities = document.createElement("ul");
      button.type = "button";
      button.dataset.country = code;
      cities.id = "visitor-cities-" + code.toLowerCase();
      cities.className = "visitor-origin-cities";
      cities.hidden = true;
      button.setAttribute("aria-controls", cities.id);
      button.setAttribute("aria-expanded", "false");
      name.className = "visitor-country-label";
      name.textContent = originName(code);
      count.textContent = formatNumber.format(visits);
      button.append(name, count);
      button.addEventListener("click", () => selectCountry(code));
      visitOrigins.filter((location) => location.code === code)
        .sort((left, right) => right.visits - left.visits || (left.city || "").localeCompare(right.city || ""))
        .forEach((location) => {
          const city = document.createElement("li");
          const cityButton = document.createElement("button");
          const cityName = document.createElement("span");
          const cityCount = document.createElement("strong");
          cityButton.type = "button";
          cityButton.dataset.visitorLocation = locationKey(location);
          cityButton.setAttribute("aria-pressed", "false");
          cityName.textContent = location.city || locationScope(code) + " only";
          cityCount.textContent = formatNumber.format(location.visits);
          cityButton.append(cityName, cityCount);
          cityButton.addEventListener("click", () => selectLocation(location, cityButton));
          city.append(cityButton);
          cities.append(city);
        });
      row.append(button, cities);
      fragment.append(row);
    });
    origins.replaceChildren(fragment);
    updateOriginsVisibility();
    empty.hidden = rows.length > 0;
  }

  function showDayTooltip(bar) {
    const chart = chartScroll.getBoundingClientRect();
    const column = bar.getBoundingClientRect();
    const center = column.left + column.width / 2 - chart.left;
    dayTooltip.hidden = center < 0 || center > chart.width;
    if (dayTooltip.hidden) return;
    dayTooltip.textContent = bar.getAttribute("aria-label");
    const width = dayTooltip.offsetWidth;
    dayTooltip.style.left = Math.max(4, Math.min(chart.width - width - 4, center - width / 2)) + "px";
  }

  function showFocusedDay() {
    const focused = document.activeElement;
    if (focused instanceof HTMLButtonElement && bars.contains(focused)) showDayTooltip(focused);
    else dayTooltip.hidden = true;
  }

  function renderTrend(days) {
    const scrollable = days.length > 60;
    dayTooltip.hidden = true;
    chartScroll.scrollLeft = 0;
    bars.style.setProperty("--visitor-chart-width", scrollable ? (days.length * 10) + "px" : "0px");
    const highest = Math.max(1, ...days.map((day) => day.visits));
    bars.replaceChildren(...days.map(({ date, visits }, index) => {
      const bar = document.createElement("button");
      const label = formatDate.format(new Date(date + "T00:00:00Z")) + " · " + visitCountLabel(visits);
      bar.type = "button";
      bar.tabIndex = index === 0 ? 0 : -1;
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
    // Count the same country and region groups shown in Top origins.
    visitOrigins = reportingOrigins(Array.isArray(data.origins) ? data.origins : data.countries);
    const totals = new Map();
    for (const { code, visits } of visitOrigins) {
      totals.set(code, (totals.get(code) || 0) + visits);
    }
    const rows = Array.from(totals, ([code, visits]) => ({ code, visits }))
      .sort((left, right) => right.visits - left.visits || left.code.localeCompare(right.code));

    const stats = {
      "[data-visitor-all-time]": data.summary.allTimeVisits,
      "[data-visitor-total]": data.summary.visits,
      "[data-visitor-count]": rows.length,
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
    periodVisits = data.summary.visits;
    expandedCountry = null;
    setSelection();
    renderOrigins(rows);
    renderTrend(data.daily);
    renderMarkers();
  }

  async function refresh() {
    if (panel.hidden) return;
    worldMap?.resize();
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
    visitOrigins = [];
    periodVisits = 0;
    expandedCountry = null;
    setSelection();
    origins.replaceChildren();
    updateOriginsVisibility();
    empty.hidden = true;
    trend.hidden = true;
    dashboard.querySelectorAll("[data-visitor-total], [data-visitor-count]").forEach((total) => { total.textContent = "—"; });
    renderMarkers();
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
  originsToggle.addEventListener("click", () => {
    updateOriginsVisibility(originsToggle.getAttribute("aria-expanded") !== "true");
  });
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
  bars.addEventListener("pointerover", (event) => {
    if (event.target instanceof HTMLButtonElement) showDayTooltip(event.target);
  });
  bars.addEventListener("pointerleave", showFocusedDay);
  bars.addEventListener("focusin", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    bars.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
    event.target.tabIndex = 0;
    showDayTooltip(event.target);
  });
  bars.addEventListener("focusout", (event) => {
    if (!bars.contains(event.relatedTarget)) dayTooltip.hidden = true;
  });
  bars.addEventListener("click", (event) => {
    if (event.target instanceof HTMLButtonElement) showDayTooltip(event.target);
  });
  bars.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    if (event.key === "Escape") {
      dayTooltip.hidden = true;
      return;
    }
    const following = {
      ArrowLeft: event.target.previousElementSibling,
      ArrowRight: event.target.nextElementSibling,
      Home: bars.firstElementChild,
      End: bars.lastElementChild,
    };
    if (!Object.hasOwn(following, event.key)) return;
    event.preventDefault();
    following[event.key]?.focus();
  });
  chartScroll.addEventListener("scroll", showFocusedDay, { passive: true });
  zoomIn.addEventListener("click", () => changeZoom(1));
  zoomOut.addEventListener("click", () => changeZoom(-1));
  function closeCard() {
    const trigger = selectedOrigin?.trigger;
    setSelection();
    if (trigger?.isConnected && !trigger.closest("[hidden]")) trigger.focus({ preventScroll: true });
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
    if (!card.contains(event.target) && !mapControls.contains(event.target) &&
      !event.target.closest(".visitor-origins, [data-visitor-marker]")) setSelection();
  });
  refresh();
})();
