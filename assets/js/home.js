import { loadSavedAlerts, saveAlerts } from "./alert-cache.js?v=20261231";
import {
  activeUntil,
  ALERT_WINDOW_DAYS,
  applyThresholds,
  fetchAlerts,
  isActive,
  isWorldwideAlert,
  SEVERITY_ORDER,
  WORLDWIDE_AREA,
} from "./alerts.js?v=20261231";
import { markAlertsSeen } from "./background.js?v=20261231";
import { checklistsFor, helpLinksFor, PREPARE_LINKS } from "./guidance.js?v=20261231";
import { hazardLabel } from "./hazards.js?v=20261231";
import { mergeAlerts, nextAlertTransition, refreshMergedAlert } from "./merge.js?v=20261231";
import { describePlace, matchesFilters, placeKey, placeOptions } from "./places.js?v=20261231";
import { buildWarning, shareWarning, warningLink } from "./notify.js?v=20261231";
import {
  followOtherTabs,
  loadLocations,
  loadLocationsStrict,
  reconcileCheckInAlerts,
  saveCheckIns,
} from "./store.js?v=20261231";
import { drawGraticule, drawLand, drawMarkers } from "./worldmap.js?v=20261231";
import {
  createWeatherIcon,
  fetchWeather,
  formatTemperature,
  isRoughWeather,
} from "./weather.js?v=20261231";
import { savePlaces } from "./watch-db.js?v=20261231";

const refreshButton = document.querySelector("#refresh-alerts");
const clearFiltersButton = document.querySelector("#clear-filters");
const worldwideToggle = document.querySelector("#toggle-worldwide");
const countryFilter = document.querySelector("#filter-country");
const cityFilter = document.querySelector("#filter-city");
const severityFilter = document.querySelector("#filter-severity");
const severityChips = document.querySelector("#severity-chips");
const refreshStatus = document.querySelector("#refresh-status");
const staleBanner = document.querySelector("#stale-banner");
const filterHint = document.querySelector("#filter-hint");
const mapSummary = document.querySelector("#map-summary");
const markerGroup = document.querySelector("#map-markers");
const locationList = document.querySelector("#locations");
const emptyState = document.querySelector("#empty-state");
const noMatches = document.querySelector("#no-matches");

const locationTemplate = document.querySelector("#location-template");
const alertTemplate = document.querySelector("#alert-template");
const personTemplate = document.querySelector("#person-template");

const locations = loadLocations();
/**
 * Alert results per location id: `{ status, alerts, errors, stale, asOf,
 * missing }`. `stale` is true when no feed answered; the alerts are then the
 * ones saved at `asOf`, or none at all when `asOf` is null, and `missing` names
 * the feeds that are not among them.
 */
const results = new Map();
/** Live weather per location id: `{ status, weather, error }`. */
const weatherResults = new Map();
/** Safety check-in persistence errors, shown until the next successful save. */
const checkInErrors = new Map();
const unverifiedCheckIns = new Set();
/** Location ids whose ended warnings are being removed from `alertIds`. */
const retiringWarnings = new Set();
/**
 * `severity` holds every selected severity key; empty means "all of them".
 * `worldwide` is false while the reader hides the alerts that reach every
 * location.
 */
const filters = { country: "", city: "", severity: [], worldwide: true };
/** Labels for filters that came from the URL and match no location. */
const filterLabels = { country: "", city: "" };
/** Ids of the cards the reader has folded away. */
const collapsed = new Set();
/** Keys (`<location id>:<section>`) of the inner sections that are open. */
const openSections = new Set();
/** Longest delay setTimeout can hold; a longer one would fire at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
let expiryTimer = null;
/** Id of the card that lists the alerts affecting every location. */
const WORLDWIDE_ID = "worldwide";
const NOAA_SOURCE = "NOAA Space Weather Prediction Center";
let selectedId = null;
/** True while a refresh of the alert and weather feeds is in flight. */
let refreshing = false;
/** Invalidates work from an older refresh or older setup snapshot. */
let refreshGeneration = 0;
let setupGeneration = 0;

drawGraticule(document.querySelector("#map-graticule"));
drawLand(document.querySelector("#map-land"));

function formatDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString();
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** An OpenStreetMap link to the location, for the warning message. */
function warningLinkForLocation(location) {
  const lat = location.lat.toFixed(4);
  const lon = location.lon.toFixed(4);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=9/${lat}/${lon}`;
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error) || String(error);
  } catch {
    return String(error);
  }
}

function resultFor(location) {
  return results.get(location.id) ?? { status: "loading", alerts: [], errors: [] };
}

function weatherFor(location) {
  return (
    weatherResults.get(location.id) ?? {
      status: "loading",
      weather: null,
      error: null,
    }
  );
}

function topSeverity(alerts) {
  let best = "None";
  let bestRank = SEVERITY_ORDER.length;
  for (const alert of alerts) {
    const rank = SEVERITY_ORDER.indexOf(alert.severity);
    const safeRank = rank === -1 ? SEVERITY_ORDER.length - 1 : rank;
    if (safeRank < bestRank) {
      bestRank = safeRank;
      best = alert.severity;
    }
  }
  return best;
}

/**
 * The alerts of a location that pass its own settings, minus the ones that
 * affect the whole planet. `hidden` counts what the settings leave out.
 */
function watchedAlerts(location) {
  return applyThresholds(
    resultFor(location).alerts.filter((alert) => !isWorldwideAlert(alert)),
    location.watch,
  );
}

function localAlerts(location) {
  return watchedAlerts(location).shown;
}

function activeAlerts(alerts) {
  return alerts.filter((alert) => isActive(alert));
}

/** The time of day, with the date as well when that is not today. */
function formatAsOf(value) {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** "2 h 5 min" until `time`, in milliseconds. */
function formatRemaining(time) {
  const minutes = Math.max(1, Math.ceil((time - Date.now()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return [
    days > 0 && `${days} d`,
    hours > 0 && `${hours} h`,
    days === 0 && minutes % 60 > 0 && `${minutes % 60} min`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** True while the selected severity filters, if any, keep this alert. */
function matchesSeverity(alert) {
  return (
    filters.severity.length === 0 ||
    filters.severity.includes(placeKey(alert.severity))
  );
}

function filterAlerts(alerts) {
  return alerts.filter(matchesSeverity);
}

/** Every worldwide alert reported for `shown`, each listed only once. */
function worldwideAlerts(shown) {
  if (!filters.worldwide || shown.length === 0) return [];
  const freshNoaaSnapshot = locations
    .map((location) => ({ location, result: resultFor(location) }))
    .filter(
      ({ result }) =>
        result.stale === false &&
        !result.missing?.includes(NOAA_SOURCE),
    )
    .sort((a, b) => {
      const time = (value) => typeof value === "number" ? value : Date.parse(value);
      const difference = time(a.result.feedCoverage?.[NOAA_SOURCE]) -
        time(b.result.feedCoverage?.[NOAA_SOURCE]);
      const firstOrder = a.result.feedOrder?.[NOAA_SOURCE];
      const secondOrder = b.result.feedOrder?.[NOAA_SOURCE];
      return difference || (Number.isSafeInteger(firstOrder) && Number.isSafeInteger(secondOrder)
        ? firstOrder - secondOrder
        : (a.result.noaaCompletionOrder ?? 0) - (b.result.noaaCompletionOrder ?? 0));
    })
    .at(-1);
  const savedNoaaSnapshot = freshNoaaSnapshot ? null : locations
    .map((location) => ({
      location,
      result: resultFor(location).status === "ready"
        ? savedResult(location, [])
        : null,
    }))
    .filter(({ result }) =>
      result && !result.missing?.includes(NOAA_SOURCE) &&
      result.feedCoverage?.[NOAA_SOURCE] != null,
    )
    .sort((a, b) => {
      const time = (value) => typeof value === "number" ? value : Date.parse(value);
      const difference = time(a.result.feedCoverage[NOAA_SOURCE]) -
        time(b.result.feedCoverage[NOAA_SOURCE]);
      const firstOrder = a.result.feedOrder?.[NOAA_SOURCE];
      const secondOrder = b.result.feedOrder?.[NOAA_SOURCE];
      return difference || (Number.isSafeInteger(firstOrder) && Number.isSafeInteger(secondOrder)
        ? firstOrder - secondOrder : 0);
    })
    .at(-1);
  const noaaSnapshot = freshNoaaSnapshot ?? savedNoaaSnapshot;
  const noaaLocationId = noaaSnapshot?.location.id;
  const shownIds = new Set(shown.map(({ id }) => id));
  const candidates = new Map(shown.map((location) => [location.id, location]));
  if (noaaSnapshot) {
    candidates.set(noaaSnapshot.location.id, noaaSnapshot.location);
  }
  const seen = new Set();
  const alerts = [];
  for (const location of candidates.values()) {
    const usesSavedNoaa = location.id === noaaLocationId && savedNoaaSnapshot;
    const isNoaa = (alert) =>
      (alert.sources ?? [{ name: alert.source }]).some(({ name }) => name === NOAA_SOURCE);
    const reports = usesSavedNoaa
      ? [
          ...resultFor(location).alerts.filter((alert) => !isNoaa(alert)),
          ...savedNoaaSnapshot.result.alerts.filter(isNoaa),
        ]
      : resultFor(location).alerts;
    for (const alert of reports) {
      const sources = alert.sources ?? [{ name: alert.source }];
      const noaa = sources.some(({ name }) => name === NOAA_SOURCE);
      if (!shownIds.has(location.id) && !noaa) continue;
      if (noaa && noaaSnapshot && location.id !== noaaLocationId) continue;
      if (!isWorldwideAlert(alert) || seen.has(alert.id)) continue;
      seen.add(alert.id);
      alerts.push(noaa && savedNoaaSnapshot
        ? { ...alert, cachedNoaaAsOf: savedNoaaSnapshot.result.feedCoverage[NOAA_SOURCE] }
        : alert);
    }
  }
  return filterAlerts(alerts);
}

/** True when only some of the feeds answered the last refresh. */
function isIncomplete(result) {
  return result.stale === false && result.errors.length > 0;
}

/** Locations kept by the country and city filters. */
function placeMatches() {
  return locations.filter((location) => matchesFilters(location, filters));
}

function visibleLocations() {
  return placeMatches().filter((location) => {
    // A location still loading is kept so the list does not flash empty.
    if (filters.severity.length === 0 || resultFor(location).status === "loading") {
      return true;
    }
    return filterAlerts(localAlerts(location)).length > 0;
  });
}

function pluralise(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function safeCount(location) {
  return location.people.filter((person) => person.safeAt).length;
}

function sameAlertIds(left, right) {
  const first = new Set(left ?? []);
  const second = new Set(right ?? []);
  return first.size === second.size && [...first].every((id) => second.has(id));
}

function syncSavedCheckIns(location) {
  const fresh = loadLocations().find(({ id }) => id === location.id);
  if (!fresh) return null;
  location.alertIds = fresh.alertIds;
  location.alertValidity = fresh.alertValidity;
  location.alertsAsOf = fresh.alertsAsOf;
  if (fresh.alertWatchChange) location.alertWatchChange = fresh.alertWatchChange;
  else delete location.alertWatchChange;
  for (const person of location.people) {
    const saved = fresh.people.find(({ id }) => id === person.id);
    if (saved) person.safeAt = saved.safeAt;
  }
  return fresh;
}

/**
 * Forgets warnings that expired on screen, so that one which becomes active
 * again asks everybody for a new check-in.
 */
async function retireEndedWarnings(location) {
  if (retiringWarnings.has(location.id) || unverifiedCheckIns.has(location.id)) {
    return;
  }
  if (!location.alertIds.some((id) =>
    Number.isFinite(location.alertValidity?.[id]) &&
    location.alertValidity[id] <= Date.now(),
  )) return;

  retiringWarnings.add(location.id);
  try {
    const saved = await reconcileCheckInAlerts(location.id);
    // A failed write is tried again on the next render.
    if (saved) syncSavedCheckIns(location);
  } finally {
    retiringWarnings.delete(location.id);
  }
}

function alertSources(alert) {
  return [...new Set(alert.components
    ? alert.components.map((component) => component.source).filter(Boolean)
    : (alert.sources?.length ? alert.sources.map(({ name }) => name).filter(Boolean)
      : String(alert.source ?? "").split(" + ").filter(Boolean)))];
}

async function syncSafetyCheckIns(
  location,
  { alerts, errors, alertIdsAtStart, asOf, cached, watchChange, feedVersions },
  isStillCurrent,
) {
  if (alerts.length === 0 && errors.length > 0) return null;
  const resolved = await reconcileCheckInAlerts(
    location.id,
    {
      groups: alerts.map((alert) => {
        const until = activeUntil(alert);
        return {
          ids: alert.ids,
          until: until === Infinity ? null : Number.isFinite(until) ? until : 0,
          sources: alertSources(alert),
        };
      }),
      partial: errors.length > 0,
      alertIdsAtStart: alertIdsAtStart ?? location.alertIds,
      asOf: (typeof asOf === "number" ? asOf : Date.parse(asOf)) || 0,
      cached,
      watchChange,
      feedVersions,
    },
    isStillCurrent,
  );
  return { resolved };
}

// A mixed snapshot is no newer than the oldest local feed it contains.
function checkInSnapshot(location, result) {
  const alerts = applyThresholds(
    result.alerts.filter((alert) => !isWorldwideAlert(alert)),
    location.watch,
  ).shown;
  const times = Object.entries(result.feedCoverage ?? {})
    .filter(([name]) => name !== NOAA_SOURCE)
    .map(([, value]) => typeof value === "number" ? value : Date.parse(value))
    .filter(Number.isFinite);
  const feedVersions = Object.fromEntries(
    Object.entries(result.feedCoverage ?? {}).flatMap(([source, value]) => {
      const time = typeof value === "number" ? value : Date.parse(value);
      if (!Number.isFinite(time)) return [];
      return [[source, { time, order: result.feedOrder?.[source] }]];
    }),
  );
  for (const [source, version] of Object.entries(result.componentFeedVersions ?? {})) {
    if (!feedVersions[source]) feedVersions[source] = version;
  }
  const legacyTime = typeof result.asOf === "number" ? result.asOf : Date.parse(result.asOf);
  for (const alert of alerts) {
    for (const source of alertSources(alert)) {
      if (source && !result.missing?.includes(source) &&
          !feedVersions[source] && Number.isFinite(legacyTime)) {
        feedVersions[source] = { time: legacyTime };
      }
    }
  }
  return {
    alerts,
    errors: result.errors,
    asOf: times.length ? Math.min(...times) : result.asOf,
    feedVersions: Object.keys(feedVersions).length ? feedVersions : undefined,
  };
}

function savedFeedTime(saved, name) {
  return saved?.feedCoverage?.[name] ??
    (saved && !saved.missing?.includes(name) ? saved.asOf : undefined);
}

function cacheIncludesFeeds(saved, coverage, order) {
  return saved && Object.entries(coverage).every(([name, time]) => {
    const value = savedFeedTime(saved, name);
    const savedTime = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(savedTime) || savedTime < time) return false;
    return savedTime > time || !Number.isSafeInteger(order?.[name]) ||
      !Number.isSafeInteger(saved.feedOrder?.[name]) ||
      saved.feedOrder[name] >= order[name];
  });
}

function newerCachedFeeds(saved, coverage, order) {
  if (!saved) return new Set();
  return new Set(Object.entries(coverage).flatMap(([name, value]) => {
    const time = typeof value === "number" ? value : Date.parse(value);
    const savedValue = savedFeedTime(saved, name);
    const savedTime = typeof savedValue === "number" ? savedValue : Date.parse(savedValue);
    if (!Number.isFinite(time) || !Number.isFinite(savedTime)) return [];
    if (savedTime > time) return [name];
    return savedTime === time &&
      Number.isSafeInteger(order?.[name]) &&
      Number.isSafeInteger(saved.feedOrder?.[name]) &&
      saved.feedOrder[name] > order[name]
      ? [name]
      : [];
  }));
}

function alertsWithNewerCachedFeeds(alerts, saved, newer) {
  if (newer.size === 0) return alerts;
  const current = alerts.flatMap((alert) =>
    Array.isArray(alert.components) ? alert.components : [alert],
  ).filter((component) => !newer.has(component.source));
  const accepted = saved.alerts.flatMap((alert) => {
    if (Array.isArray(alert.components)) {
      return alert.components.filter((component) => newer.has(component.source));
    }
    const sources = alertSources(alert);
    return sources.length > 0 && sources.every((source) => newer.has(source))
      ? [alert]
      : [];
  });
  const rank = (alert) => {
    const index = SEVERITY_ORDER.indexOf(alert.severity);
    return index < 0 ? SEVERITY_ORDER.length : index;
  };
  return mergeAlerts([...current, ...accepted]).sort((a, b) => rank(a) - rank(b));
}

function partialCheckInSource({
  alerts,
  saved,
  newer,
  errors,
  asOf,
  missing,
  feedCoverage,
  feedOrder,
}) {
  const missingFeeds = new Set(missing);
  const displayedFeeds = new Set(alerts.flatMap(alertSources));
  const retained = (saved?.alerts ?? []).flatMap((alert) => {
    if (Array.isArray(alert.components)) {
      return alert.components.filter((component) =>
        missingFeeds.has(component.source) && !displayedFeeds.has(component.source),
      );
    }
    const sources = alertSources(alert);
    return sources.length > 0 && sources.every((source) =>
      missingFeeds.has(source) && !displayedFeeds.has(source),
    ) ? [alert] : [];
  });
  const checkInAlerts = mergeAlerts([
    ...alerts.flatMap((alert) =>
      Array.isArray(alert.components) ? alert.components : [alert],
    ),
    ...retained.flatMap((alert) =>
      Array.isArray(alert.components) ? alert.components : [alert],
    ),
  ]);
  const acceptedCoverage = { ...feedCoverage };
  const acceptedOrder = { ...feedOrder };
  for (const source of new Set([...newer, ...missingFeeds])) {
    const savedTime = savedFeedTime(saved, source);
    if (savedTime === undefined) continue;
    if (missingFeeds.has(source) && Object.hasOwn(feedCoverage, source) &&
        !newer.has(source)) continue;
    acceptedCoverage[source] = savedTime;
    const order = saved.feedOrder?.[source];
    if (Number.isSafeInteger(order)) acceptedOrder[source] = order;
    else delete acceptedOrder[source];
  }
  return {
    alerts: checkInAlerts,
    errors,
    asOf,
    missing,
    feedCoverage: acceptedCoverage,
    feedOrder: acceptedOrder,
    componentFeedVersions: saved?.componentFeedVersions ?? {},
  };
}

/* ---------------------------------------------------------------- filters */

/**
 * Fills a filter with `options`.
 *
 * Every alert and weather response re-renders the page, and rebuilding a
 * `<select>` closes the list a reader has just opened, so the options are only
 * replaced when they actually changed.
 */
function fillSelect(select, options, selectedKey, allLabel) {
  const signature = JSON.stringify([
    allLabel,
    options.map((option) => [option.key, option.label]),
  ]);

  if (select.dataset.options !== signature) {
    select.textContent = "";
    const all = document.createElement("option");
    all.value = "";
    all.textContent = allLabel;
    select.append(all);

    for (const option of options) {
      const node = document.createElement("option");
      node.value = option.key;
      node.textContent = option.label;
      select.append(node);
    }
    select.dataset.options = signature;
  }

  if (select.value !== selectedKey) {
    select.value = selectedKey;
  }
}

/**
 * Fills the severity filter with a checkbox per `options` entry and ticks
 * `selectedKeys`.
 *
 * Checkboxes replace a `<select multiple>`: ticking several severities takes
 * one tap each instead of a ctrl-click, which no touch device offers.
 */
function fillChips(container, options, selectedKeys) {
  const signature = JSON.stringify(
    options.map((option) => [option.key, option.label]),
  );

  if (container.dataset.options !== signature) {
    container.textContent = "";
    for (const option of options) {
      const label = document.createElement("label");
      label.className = "chip";
      label.dataset.severity = option.label;

      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = option.key;
      input.dataset.severityChip = "";

      const text = document.createElement("span");
      text.textContent = option.label;

      label.append(input, text);
      container.append(label);
    }
    container.dataset.options = signature;
  }

  for (const input of container.querySelectorAll("input[type=checkbox]")) {
    const checked = selectedKeys.includes(input.value);
    if (input.checked !== checked) {
      input.checked = checked;
    }
  }
}

/** The severities a reader can filter on, newest feeds included. */
function severityOptions() {
  return SEVERITY_ORDER.map((severity) => ({
    key: placeKey(severity),
    label: severity,
  }));
}

/**
 * Keeps a filter that matches no location selectable, so a shared link such as
 * `?country=japan` shows "no matches" instead of silently ignoring the filter.
 */
function withSelected(options, field) {
  const key = filters[field];
  if (!key || options.some((option) => option.key === key)) return options;
  return [{ key, label: filterLabels[field] || key }, ...options];
}

/** Locations a city filter can pick from, given the selected country. */
function cityPool(countryKey) {
  if (!countryKey) return locations;
  return locations.filter(
    (location) => placeKey(location.country) === countryKey,
  );
}

function renderFilters() {
  const countries = withSelected(placeOptions(locations, "country"), "country");
  const cities = withSelected(
    placeOptions(cityPool(filters.country), "city"),
    "city",
  );

  fillSelect(countryFilter, countries, filters.country, "All countries");
  fillSelect(cityFilter, cities, filters.city, "All cities");
  fillChips(severityChips, severityOptions(), filters.severity);
  worldwideToggle.setAttribute("aria-checked", String(filters.worldwide));

  countryFilter.disabled = countries.length === 0;
  cityFilter.disabled = cities.length === 0;
  severityFilter.disabled = locations.length === 0;
  worldwideToggle.disabled = locations.length === 0;
  refreshButton.disabled = refreshing || locations.length === 0;
  clearFiltersButton.disabled = !hasFilters();
  // Without a city or country on any location the place filters stay empty,
  // which otherwise looks like a broken control.
  filterHint.hidden =
    locations.length === 0 || countries.length > 0 || cities.length > 0;
}

function hasFilters() {
  return Boolean(
    filters.country ||
      filters.city ||
      filters.severity.length ||
      !filters.worldwide,
  );
}

function syncFiltersToUrl() {
  const params = new URLSearchParams(window.location.search);
  for (const field of ["country", "city"]) {
    if (filters[field]) {
      params.set(field, filters[field]);
    } else {
      params.delete(field);
    }
  }
  if (filters.severity.length > 0) {
    params.set("severity", filters.severity.join(","));
  } else {
    params.delete("severity");
  }
  // Only the non-default choice is worth carrying in a shared link.
  if (filters.worldwide) {
    params.delete("worldwide");
  } else {
    params.set("worldwide", "0");
  }
  const query = params.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}`,
  );
}

function readFiltersFromUrl() {
  const params = new URLSearchParams(window.location.search);
  for (const field of ["country", "city"]) {
    const raw = String(params.get(field) ?? "").trim();
    filters[field] = placeKey(raw);
    filterLabels[field] = raw;
  }
  const known = severityOptions().map((option) => option.key);
  const wanted = String(params.get("severity") ?? "")
    .split(",")
    .map((value) => placeKey(value))
    .filter((value) => known.includes(value));
  // Ordered and de-duplicated so `?severity=severe,extreme` and
  // `?severity=extreme,severe` are the same filter.
  filters.severity = known.filter((key) => wanted.includes(key));
  // Only `worldwide=0` hides them: that is the value syncFiltersToUrl writes.
  filters.worldwide = String(params.get("worldwide") ?? "").trim() !== "0";
}

/* -------------------------------------------------------------------- map */

function renderMap(shown) {
  const markers = shown.map((location) => {
    const result = resultFor(location);
    const alerts = activeAlerts(filterAlerts(localAlerts(location)));
    const alertCount = alerts.length;
    const place = describePlace(location);
    const label = `${location.name}${place ? ` (${place})` : ""} — ${
      result.status === "loading"
        ? "loading alerts"
        : result.stale && !result.asOf
          ? "alerts could not be loaded"
          : `${pluralise(alertCount, "active alert", "active alerts")}${
              result.stale ? `, as of ${formatAsOf(result.asOf)}` : ""
            }${isIncomplete(result) ? ", some feeds unavailable" : ""}`
    }`;
    return {
      id: location.id,
      label,
      lat: location.lat,
      lon: location.lon,
      alertCount,
      severity: topSeverity(alerts),
      selected: location.id === selectedId,
    };
  });

  drawMarkers(markerGroup, markers, { onSelect: selectLocation });
}

function renderSummary(shown, worldwide) {
  if (locations.length === 0) {
    mapSummary.textContent =
      "No locations yet. Add them on the setup page to see them on the map.";
    return;
  }

  const parts = [];
  const loading = shown.filter(
    (location) => resultFor(location).status === "loading",
  ).length;
  const listed = shown
    .flatMap((location) => filterAlerts(localAlerts(location)))
    .concat(worldwide);
  const totalAlerts = listed.length;
  parts.push(
    `${pluralise(totalAlerts, "alert", "alerts")} in the last ${ALERT_WINDOW_DAYS} days across ${pluralise(
      shown.length,
      "location",
      "locations",
    )}.`,
  );
  if (totalAlerts > 0) {
    parts.push(`${activeAlerts(listed).length} active now.`);
  }
  if (shown.some((location) => resultFor(location).stale)) {
    parts.push("Not live: these are saved alerts or could not be loaded.");
  }
  if (shown.some((location) => isIncomplete(resultFor(location)))) {
    parts.push("Some feeds could not be loaded, so alerts may be missing.");
  }
  if (shown.length !== locations.length) {
    parts.push(
      `Showing ${shown.length} of ${pluralise(
        locations.length,
        "location",
        "locations",
      )}.`,
    );
  }
  if (worldwide.length > 0) {
    parts.push(
      `Including ${pluralise(
        worldwide.length,
        "alert",
        "alerts",
      )} affecting everywhere.`,
    );
  }
  if (!filters.worldwide) {
    parts.push("Worldwide alerts are hidden.");
  }
  if (loading > 0) {
    parts.push(`Loading ${loading} more…`);
  }
  mapSummary.textContent = parts.join(" ");
}

function selectLocation(id) {
  selectedId = selectedId === id ? null : id;
  // A folded card would hide the alerts the reader just asked to see.
  if (selectedId) {
    collapsed.delete(id);
    // render() reads the state back from the cards on the page.
    const details = locationList.querySelector(
      `[data-location-id="${CSS.escape(id)}"] [data-location-details]`,
    );
    if (details) details.open = true;
  }
  render();
  const node = locationList.querySelector(`[data-location-id="${CSS.escape(id)}"]`);
  if (node && selectedId) {
    node.scrollIntoView({
      block: "nearest",
      behavior: globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }
}

/* ------------------------------------------------------------------ lists */

/** What is known about the end of an alert, as text for its card. */
function endText(alert, active) {
  if (!active) {
    const ended = formatDate(alert.expires);
    if (ended) return `Ended: ${ended}`;
    if (alert.ongoing === false) return "Ended";
    return "No end time published; not reported in the last 24 hours";
  }
  if (alert.expires) return `Until: ${formatDate(alert.expires)}`;
  if (alert.ongoing) {
    const updated = formatDate(alert.updated);
    return `Still open at the source${updated ? `, last report ${updated}` : ""}`;
  }
  return "No end time published";
}

function updateCountdowns() {
  for (const element of locationList.querySelectorAll("[data-until]")) {
    element.textContent = `Expires in ${formatRemaining(Number(element.dataset.until))}`;
  }
}

/** Renders again as soon as the next alert on the page expires. */
function scheduleExpiry() {
  clearTimeout(expiryTimer);
  const now = Date.now();
  const next = Math.min(
    ...locations
      .flatMap((location) => resultFor(location).alerts)
      .concat(worldwideAlerts(placeMatches()))
      .flatMap((alert) => [
        nextAlertTransition(alert, now),
        Date.parse(alert.messageExpires),
      ])
      .filter((time) => time > now),
  );
  if (!Number.isFinite(next)) return;
  expiryTimer = setTimeout(render, Math.min(next - now + 1, MAX_TIMEOUT_MS));
}

/** One link per source, so a merged alert credits every report. */
function renderAlertLinks(item, alert) {
  const link = item.querySelector("[data-alert-link]");
  const sources = alert.sources ?? [{ name: alert.source, url: alert.url }];
  for (const { name, url } of sources) {
    const href = safeUrl(url);
    if (!href) continue;
    const node = link.cloneNode(true);
    node.href = href;
    if (sources.length > 1) node.textContent = `Details: ${name}`;
    link.before(node, " ");
  }
  link.remove();
}

/**
 * Keeps an inner section the way the reader left it: every render rebuilds
 * the cards from the template.
 */
function setupSection(details, key) {
  details.open = openSections.has(key);
  details.addEventListener("toggle", () => {
    if (details.open) {
      openSections.add(key);
    } else {
      openSections.delete(key);
    }
  });
}

/** Lists active alerts first and folds the ones that are over away. */
function renderAlerts(node, alerts) {
  const active = activeAlerts(alerts);
  const past = alerts.filter((alert) => !active.includes(alert));

  node.querySelector("[data-active-heading]").hidden = active.length === 0;
  fillAlertList(node.querySelector("[data-alerts]"), active, true);

  const history = node.querySelector("[data-history]");
  history.hidden = past.length === 0;
  history.querySelector("[data-history-summary]").textContent =
    `Reported in the last ${ALERT_WINDOW_DAYS} days, no longer active (${past.length})`;
  fillAlertList(history.querySelector("[data-past-alerts]"), past, false);
  setupSection(history, `${node.dataset.locationId}:history`);
}

function fillAlertList(list, alerts, active) {
  list.textContent = "";

  for (const alert of alerts) {
    const item = alertTemplate.content.firstElementChild.cloneNode(true);
    item.dataset.alertIds = JSON.stringify(alert.ids ?? [alert.id]);
    item.dataset.severity = alert.severity;
    item.dataset.active = String(active);
    item.querySelector("[data-alert-severity]").textContent = alert.severity;
    item.querySelector("[data-alert-source]").textContent = alert.source;
    item.querySelector("[data-alert-event]").textContent = alert.event;
    item.querySelector("[data-alert-headline]").textContent = alert.headline;
    const messageStale = item.querySelector("[data-message-stale]");
    if (messageStale) {
      messageStale.hidden = !(Date.parse(alert.messageExpires) <= Date.now());
    }

    const meta = [
      alert.area && `Area: ${alert.area}`,
      formatDate(alert.effective) && `From: ${formatDate(alert.effective)}`,
      endText(alert, active),
    ].filter(Boolean);
    item.querySelector("[data-alert-meta]").textContent = meta.join(" · ");

    const countdown = item.querySelector("[data-alert-countdown]");
    countdown.hidden = !(active && alert.expires);
    if (!countdown.hidden) countdown.dataset.until = String(activeUntil(alert));

    renderAlertLinks(item, alert);
    list.append(item);
  }
}

function externalLink({ label, url }) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label;
  return link;
}

/** What to do about the active hazards, and where official help is listed. */
function renderGuidance(node, location, active) {
  const details = node.querySelector("[data-guidance]");
  const container = node.querySelector("[data-checklists]");
  const checklists = checklistsFor(active.map((alert) => alert.hazard));
  node.querySelector("[data-guidance-summary]").textContent =
    checklists.length > 0
      ? `What to do: ${checklists.map(({ hazard }) => hazardLabel(hazard)).join(", ")}`
      : "Prepare and find help";

  for (const { hazard, steps, url } of checklists) {
    const heading = document.createElement("h5");
    heading.textContent = hazardLabel(hazard);
    const list = document.createElement("ul");
    for (const step of steps) {
      const item = document.createElement("li");
      item.textContent = step;
      list.append(item);
    }
    container.append(
      heading,
      list,
      externalLink({ label: `Full ${hazardLabel(hazard).toLowerCase()} guide`, url }),
    );
  }

  const links = node.querySelector("[data-help-links]");
  for (const link of [...helpLinksFor(location.country), ...PREPARE_LINKS]) {
    const item = document.createElement("li");
    item.append(externalLink(link));
    links.append(item);
  }
  setupSection(details, `${location.id}:guidance`);
}

/**
 * Shows the links that warn a person through the apps on the device. Each
 * link is only offered when their contact suits it, so an email address gets
 * "Email" and a phone number gets "Text" and "WhatsApp".
 */
function renderWarnLinks(item, person, warning) {
  const container = item.querySelector("[data-warn-links]");
  const channels = [
    ["[data-warn-email]", "email", `Email a warning to ${person.name}`],
    ["[data-warn-sms]", "sms", `Text a warning to ${person.name}`],
    ["[data-warn-whatsapp]", "whatsapp", `Send ${person.name} a warning on WhatsApp`],
  ];

  let offered = 0;
  for (const [selector, channel, label] of channels) {
    const link = item.querySelector(selector);
    const href = warningLink(person, warning, channel);
    if (href) {
      link.href = href;
      link.setAttribute("aria-label", label);
      link.hidden = false;
      offered += 1;
    } else {
      link.remove();
    }
  }
  container.hidden = offered === 0;
}

/**
 * Wires the button that hands the warning to the system share sheet, or to
 * the clipboard when the browser has no Web Share API.
 */
function renderShareWarning(node, warning) {
  const actions = node.querySelector("[data-warn-actions]");
  const status = node.querySelector("[data-warn-status]");
  const button = node.querySelector("[data-share-warning]");
  actions.hidden = !warning;
  status.textContent = "";
  if (!warning) return;

  button.addEventListener("click", async () => {
    button.disabled = true;
    const outcome = await shareWarning(warning);
    button.disabled = false;
    status.textContent =
      {
        shared: "Warning shared.",
        copied: "Warning copied to the clipboard.",
        cancelled: "",
      }[outcome] ?? "Sharing is unavailable in this browser.";
  });
}

function renderPeople(node, location, alerting, warning = null) {
  const list = node.querySelector("[data-people]");
  const summary = node.querySelector("[data-safety-summary]");
  list.textContent = "";

  const checkInError = checkInErrors.get(location.id);
  if (checkInError) {
    summary.hidden = false;
    summary.textContent = checkInError;
  } else {
    summary.hidden = true;
    summary.textContent = "";
  }

  for (const person of location.people) {
    const item = personTemplate.content.firstElementChild.cloneNode(true);
    const checkedIn = !unverifiedCheckIns.has(location.id) && Boolean(person.safeAt);
    const showSafetyState = checkedIn && alerting;
    item.dataset.safe = showSafetyState ? "true" : "false";
    item.querySelector("[data-person-name]").textContent = person.name;
    item.querySelector("[data-person-contact]").textContent = person.contact;

    renderWarnLinks(item, person, warning);

    const safety = item.querySelector("[data-person-safety]");
    safety.hidden = !showSafetyState;
    safety.textContent = showSafetyState
      ? `Safe · ${formatDate(person.safeAt) ?? "just now"}`
      : "";

    const markSafe = item.querySelector("[data-mark-safe]");
    markSafe.hidden = checkedIn || !alerting || unverifiedCheckIns.has(location.id);
    markSafe.setAttribute("aria-label", `I'm safe: ${person.name}`);
    markSafe.addEventListener("click", async () => {
      markSafe.disabled = true;
      const alertIds = [...location.alertIds];
      const nextLocation = {
        ...location,
        alertIds,
        people: location.people.map((known) => ({
          ...known,
          safeAt: known.id === person.id ? new Date().toISOString() : known.safeAt,
        })),
      };
      const resolved = await saveCheckIns(
        nextLocation,
        globalThis.localStorage,
        person.id,
        false,
        false,
        null,
        null,
        null,
        alertIds,
      );
      if (resolved) {
        checkInErrors.delete(location.id);
        syncSavedCheckIns(location);
      } else {
        const fresh = syncSavedCheckIns(location);
        if (fresh && !sameAlertIds(fresh.alertIds, alertIds)) {
          checkInErrors.delete(location.id);
        } else {
          checkInErrors.set(
            location.id,
            "Could not save this safety check-in. Your saved status was not changed; check browser storage and try again.",
          );
        }
      }
      render();
    });

    const undoSafe = item.querySelector("[data-undo-safe]");
    undoSafe.hidden = !showSafetyState;
    undoSafe.setAttribute("aria-label", `Undo safe: ${person.name}`);
    undoSafe.addEventListener("click", async () => {
      undoSafe.disabled = true;
      const alertIds = [...location.alertIds];
      const nextLocation = {
        ...location,
        alertIds,
        people: location.people.map((known) => ({
          ...known,
          safeAt: known.id === person.id ? null : known.safeAt,
        })),
      };
      const resolved = await saveCheckIns(
        nextLocation,
        globalThis.localStorage,
        person.id,
        false,
        false,
        null,
        null,
        null,
        alertIds,
      );
      if (resolved) {
        checkInErrors.delete(location.id);
        syncSavedCheckIns(location);
      } else {
        const fresh = syncSavedCheckIns(location);
        if (fresh && !sameAlertIds(fresh.alertIds, alertIds)) {
          checkInErrors.delete(location.id);
        } else {
          checkInErrors.set(
            location.id,
            "Could not save this safety check-in. Your saved status was not changed; check browser storage and try again.",
          );
        }
      }
      render();
    });
    list.append(item);
  }

  if (checkInError) return;
  if (!alerting || location.people.length === 0) {
    summary.hidden = true;
    summary.textContent = "";
    return;
  }
  const safe = safeCount(location);
  const waiting = location.people.length - safe;
  summary.hidden = false;
  summary.dataset.allSafe = waiting === 0 ? "true" : "false";
  summary.textContent =
    waiting === 0
      ? `Safety check-in: everyone (${location.people.length}) marked safe.`
      : `Safety check-in: ${safe} of ${location.people.length} marked safe · ${waiting} still to confirm.`;
}

function addMetric(list, term, value) {
  if (value === "") return;
  // Each metric is wrapped so its label and value stay together in the grid.
  const wrapper = document.createElement("div");
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  dd.textContent = value;
  wrapper.append(dt, dd);
  list.append(wrapper);
}

function renderWeather(node, location) {
  const card = node.querySelector("[data-weather]");
  const status = card.querySelector("[data-weather-status]");
  const figure = card.querySelector("[data-weather-icon]");
  const temp = card.querySelector("[data-weather-temp]");
  const condition = card.querySelector("[data-weather-condition]");
  const observed = card.querySelector("[data-weather-observed]");
  const metrics = card.querySelector("[data-weather-metrics]");
  const { status: state, weather, error } = weatherFor(location);

  figure.textContent = "";
  metrics.textContent = "";

  if (state !== "ready" || !weather) {
    card.dataset.state = state === "loading" ? "loading" : "error";
    delete card.dataset.condition;
    delete card.dataset.rough;
    for (const element of [temp, condition, observed, metrics]) {
      element.hidden = true;
    }
    status.hidden = false;
    status.textContent =
      state === "loading"
        ? "Loading live weather…"
        : `Live weather unavailable: ${error}`;
    return;
  }

  card.dataset.state = "ready";
  card.dataset.condition = weather.icon;
  card.dataset.rough = isRoughWeather(weather) ? "true" : "false";
  status.hidden = true;
  status.textContent = "";
  for (const element of [temp, condition, observed, metrics]) {
    element.hidden = false;
  }

  const unit = weather.units.temperature;
  figure.append(createWeatherIcon(weather.icon, weather.label));
  temp.textContent = formatTemperature(weather.temperature, unit);
  condition.textContent = weather.label;
  const observedAt = formatDate(weather.observedAt);
  observed.textContent = observedAt ? `Live weather · ${observedAt}` : "Live weather";

  addMetric(
    metrics,
    "Feels like",
    weather.feelsLike === null ? "" : formatTemperature(weather.feelsLike, unit),
  );
  addMetric(
    metrics,
    "High / low",
    weather.high === null && weather.low === null
      ? ""
      : `${formatTemperature(weather.high, unit)} / ${formatTemperature(
          weather.low,
          unit,
        )}`,
  );
  addMetric(
    metrics,
    "Wind",
    weather.windSpeed === null
      ? ""
      : `${Math.round(weather.windSpeed)} ${weather.units.wind}`,
  );
  addMetric(
    metrics,
    "Humidity",
    weather.humidity === null ? "" : `${Math.round(weather.humidity)}%`,
  );
  addMetric(
    metrics,
    "Precipitation",
    weather.precipitation === null
      ? ""
      : `${weather.precipitation} ${weather.units.precipitation}`,
  );
}

/**
 * Wires a card up so it can be folded away, and restores the state the reader
 * left it in: every render rebuilds the cards from the template.
 */
function setupCollapse(node, id, onExpand = () => {}) {
  const details = node.querySelector("[data-location-details]");
  details.open = !collapsed.has(id);
  details.addEventListener("toggle", () => {
    // Toggle events are queued, so a render may have replaced this card.
    if (!details.isConnected) return;
    if (details.open) {
      collapsed.delete(id);
      onExpand();
    } else {
      collapsed.add(id);
    }
  });
}

function renderSeverityBadge(node, alerts) {
  const badge = node.querySelector("[data-location-severity]");
  const severity = topSeverity(alerts);
  badge.textContent = severity;
  badge.dataset.severity = severity;
  badge.hidden = alerts.length === 0;
}

/** One card for the alerts that reach every location, without local weather. */
function renderWorldwide(alerts) {
  const node = locationTemplate.content.firstElementChild.cloneNode(true);
  node.dataset.locationId = WORLDWIDE_ID;
  node.dataset.worldwide = "true";

  node.querySelector("[data-location-name]").textContent = WORLDWIDE_AREA;
  node.querySelector("[data-location-place]").hidden = true;
  node.querySelector("[data-location-coords]").hidden = true;
  // Worldwide alerts belong to no place, so there is no weather to report.
  node.querySelector("[data-weather]").remove();
  node.querySelector("[data-people-summary]").hidden = true;
  // Worldwide alerts belong to no location, so nobody is warned from here.
  node.querySelector("[data-warn-actions]").remove();
  node.querySelector("[data-guidance]").remove();

  const active = activeAlerts(alerts);
  renderSeverityBadge(node, active);
  const cachedAsOf = alerts.find((alert) => alert.cachedNoaaAsOf != null)?.cachedNoaaAsOf;
  const stale = node.querySelector("[data-stale]");
  stale.hidden = cachedAsOf == null;
  if (!stale.hidden) {
    stale.textContent = `NOAA alerts as of ${formatAsOf(new Date(cachedAsOf))}, may be stale.`;
  }
  node.querySelector("[data-alert-status]").textContent =
    `${pluralise(alerts.length, "alert", "alerts")} in the last ${ALERT_WINDOW_DAYS} days affecting every location. ${active.length} active now.`;

  renderAlerts(node, alerts);
  setupCollapse(node, WORLDWIDE_ID);
  locationList.append(node);
}

function renderLocation(location) {
  const result = resultFor(location);
  const { shown, hidden } = watchedAlerts(location);
  const alerts = filterAlerts(shown);
  const active = activeAlerts(alerts);
  const node = locationTemplate.content.firstElementChild.cloneNode(true);
  node.dataset.locationId = location.id;
  if (location.id === selectedId) {
    node.dataset.selected = "true";
  }

  node.querySelector("[data-location-name]").textContent = location.name;

  const place = node.querySelector("[data-location-place]");
  const placeLabel = describePlace(location);
  place.textContent = placeLabel;
  place.hidden = placeLabel === "";

  node.querySelector("[data-location-coords]").textContent =
    `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;

  renderSeverityBadge(node, active);

  const stale = node.querySelector("[data-stale]");
  stale.hidden = !(result.stale && result.asOf);
  if (!stale.hidden) {
    stale.textContent = `Alerts as of ${formatAsOf(result.asOf)}, may be stale.`;
  }

  const status = node.querySelector("[data-alert-status]");
  if (result.status === "loading") {
    status.textContent = "Loading alerts…";
  } else {
    const messages = [];
    if (result.stale && !result.asOf) {
      messages.push(
        "Alerts could not be loaded. This does not mean there are none.",
      );
    } else if (alerts.length === 0) {
      messages.push(
        result.stale
          ? "No alerts were saved for this location."
          : isIncomplete(result)
            ? "No alerts from the feeds that answered. This does not mean there are none."
            : `No alerts in the last ${ALERT_WINDOW_DAYS} days for this location.`,
      );
    } else {
      messages.push(
        `${pluralise(alerts.length, "alert", "alerts")} in the last ${ALERT_WINDOW_DAYS} days · ${pluralise(
          location.people.length,
          "person",
          "people",
        )} to notify.`,
        `${active.length} active now.`,
      );
      if (location.people.length > 0 && !unverifiedCheckIns.has(location.id)) {
        messages.push(`${safeCount(location)} marked safe.`);
      }
    }
    if (hidden > 0) {
      messages.push(`${hidden} hidden by this location's alert settings.`);
    }
    if (result.stale && result.asOf && result.missing.length > 0) {
      messages.push(
        `Missing from the saved alerts, so there may be more: ${result.missing.join(", ")}.`,
      );
    }
    messages.push(...result.errors);
    status.textContent = messages.join(" ");
  }

  const peopleSummary = node.querySelector("[data-people-summary]");
  peopleSummary.textContent =
    location.people.length === 0
      ? "Nobody will be alerted for this location yet."
      : `Will alert: ${location.people.map((person) => person.name).join(", ")}.`;

  renderWeather(node, location);
  const warning = buildWarning(location, active, {
    place: placeLabel,
    asOf: result.stale ? formatDate(result.asOf) : "",
    link: warningLinkForLocation(location),
  });
  renderShareWarning(node, warning);
  renderPeople(node, location, active.length > 0, warning);
  renderGuidance(node, location, active);
  renderAlerts(node, alerts);
  setupCollapse(node, location.id, () =>
    rememberShown(location, localAlerts(location), node),
  );
  locationList.append(node);
}

/** Says above everything else that the page is not showing live alerts. */
function renderStaleBanner() {
  const stale = locations.map(resultFor).filter((result) => result.stale);
  staleBanner.hidden = stale.length === 0;
  if (stale.length === 0) return;
  const oldest = stale
    .map((result) => result.asOf)
    .filter(Boolean)
    .sort()[0];
  const message = oldest
    ? `Not live: no alert feed could be reached. Showing saved alerts as of ${formatAsOf(oldest)}, which may be stale. New alerts may be missing.`
    : "No alert feed could be reached and no alerts are saved. This does not mean there are none.";
  // Rewriting the same text would make a screen reader announce it again.
  if (staleBanner.textContent !== message) staleBanner.textContent = message;
}

/** A card can be folded or opened before its toggle event has been handled. */
function syncCollapsed() {
  for (const card of locationList.querySelectorAll("[data-location-id]")) {
    if (card.querySelector("[data-location-details]").open) {
      collapsed.delete(card.dataset.locationId);
    } else {
      collapsed.add(card.dataset.locationId);
    }
  }
}

function render() {
  for (const [id, result] of results) {
    result.alerts = result.alerts.map((alert) => refreshMergedAlert(alert));
    const snapshot = result.checkInSnapshot;
    if (snapshot && !retiringWarnings.has(id)) {
      const refreshed = snapshot.alerts.map((alert) => refreshMergedAlert(alert));
      const activeIds = new Set(refreshed.filter((alert) => isActive(alert))
        .flatMap((alert) => alert.ids));
      const ended = snapshot.lifetimes.flatMap((lifetime, index) =>
        lifetime.active && !isActive(refreshed[index])
          ? [{ ids: snapshot.alerts[index].ids.filter((alertId) => !activeIds.has(alertId)),
              expectedUntil: lifetime.until,
              sources: alertSources(snapshot.alerts[index]) }]
          : [],
      ).filter(({ ids }) => ids.length > 0);
      if (ended.length) {
        const location = locations.find((item) => item.id === id);
        if (location) {
          retiringWarnings.add(id);
          reconcileCheckInAlerts(id, {
            retireGroups: ended,
            feedVersions: snapshot.feedVersions,
            asOf: typeof snapshot.asOf === "number" ? snapshot.asOf : Date.parse(snapshot.asOf) || 0,
          }, () => results.get(id) === result)
            .then((saved) => {
              if (saved) {
                snapshot.alerts = refreshed;
                snapshot.lifetimes.forEach((lifetime, index) => {
                  if (!isActive(refreshed[index])) lifetime.active = false;
                });
                syncSavedCheckIns(location);
              }
            })
            .finally(() => retiringWarnings.delete(id));
        }
      } else {
        snapshot.alerts = refreshed;
      }
    }
  }
  renderFilters();
  renderStaleBanner();
  const shown = visibleLocations();
  // Worldwide alerts survive a severity filter that hides every location.
  const worldwide = worldwideAlerts(placeMatches());

  emptyState.hidden = locations.length > 0;
  noMatches.hidden = locations.length === 0 || shown.length > 0;

  syncCollapsed();
  locationList.textContent = "";
  for (const location of shown) {
    renderLocation(location);
  }
  for (const location of locations) retireEndedWarnings(location);
  if (worldwide.length > 0) {
    renderWorldwide(worldwide);
  }
  observeAlertLayout();
  rememberVisibleAlerts();

  updateCountdowns();
  scheduleExpiry();
  renderMap(shown);
  renderSummary(shown, worldwide);
}

/* ------------------------------------------------------------------ alerts */

/** The saved alerts of a location, for when no feed could be reached. */
function savedResult(location, errors) {
  const saved = loadSavedAlerts(location);
  return {
    status: "ready",
    alerts: saved?.alerts ?? [],
    errors,
    stale: true,
    asOf: saved?.asOf ?? null,
    missing: saved?.missing ?? [],
    feedCoverage: saved?.feedCoverage ?? {},
    feedOrder: saved?.feedOrder ?? {},
    componentFeedVersions: saved?.componentFeedVersions ?? {},
  };
}

function intersectsViewport(element) {
  const rect = element.getBoundingClientRect();
  return (
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  );
}

/** The background check skips urgent alerts the reader has actually seen. */
function rememberShown(location, alerts, node) {
  if (!node.isConnected) return;
  if (document.visibilityState !== "visible") return;
  if (!node.querySelector("[data-location-details]")?.open) return;
  if (collapsed.has(location.id)) return;
  if (!matchesFilters(location, filters)) return;
  const visibleIds = new Set(
    [...node.querySelectorAll('[data-alert][data-active="true"]')]
      .filter(intersectsViewport)
      .flatMap((item) => {
        try {
          return JSON.parse(item.dataset.alertIds);
        } catch {
          return [];
        }
      }),
  );
  const visibleAlerts = filterAlerts(alerts).filter((alert) =>
    (alert.ids ?? [alert.id]).some((id) => visibleIds.has(id)),
  );
  markAlertsSeen(location, visibleAlerts).catch(() => {
    // Without IndexedDB there is no background check either.
  });
}

function rememberVisibleAlerts() {
  if (document.visibilityState !== "visible") return;
  for (const location of locations) {
    const node = [...locationList.querySelectorAll("[data-location-id]")]
      .find((card) => card.dataset.locationId === location.id);
    if (node) rememberShown(location, localAlerts(location), node);
  }
}

const alertLayoutObserver =
  typeof ResizeObserver === "function"
    ? new ResizeObserver(rememberVisibleAlerts)
    : null;

function observeAlertLayout() {
  alertLayoutObserver?.disconnect();
  alertLayoutObserver?.observe(locationList);
  for (const node of locationList.querySelectorAll("[data-location-id]")) {
    alertLayoutObserver?.observe(node);
  }
}

function refreshIsCurrent(generation, setup) {
  return (
    generation === refreshGeneration &&
    setup === setupGeneration
  );
}

async function showAlertResult(location, result, alertIdsAtStart, generation, setup, watchChange) {
  const snapshot = {
    ...checkInSnapshot(location, result.checkInSource ?? result),
    alertIdsAtStart,
    cached: result.stale,
    watchChange,
  };
  snapshot.lifetimes = snapshot.alerts.map((alert) => {
    const until = activeUntil(alert);
    return { active: isActive(alert), until: until === Infinity ? null : Number.isFinite(until) ? until : 0 };
  });
  const checkInSave = await syncSafetyCheckIns(
    location,
    snapshot,
    () => refreshIsCurrent(generation, setup),
  );
  if (!refreshIsCurrent(generation, setup)) return;
  if (checkInSave) {
    if (checkInSave.resolved) {
      unverifiedCheckIns.delete(location.id);
      checkInErrors.delete(location.id);
      syncSavedCheckIns(location);
    } else {
      unverifiedCheckIns.add(location.id);
      checkInErrors.set(
        location.id,
        "Could not save the latest safety check-in reset. Check browser storage and refresh; safety statuses are unavailable.",
      );
    }
  }
  result.checkInSnapshot = snapshot;
  results.set(location.id, result);
  render();
}

async function loadAlertsFor(location, generation, setup) {
  if (!refreshIsCurrent(generation, setup)) return;
  results.set(location.id, { status: "loading", alerts: [], errors: [] });
  const alertIdsAtStart = [...(location.alertIds ?? [])];
  const watchChange = location.alertWatchChange ? {
    token: location.alertWatchChange,
    watch: structuredClone(location.watch),
    lat: location.lat,
    lon: location.lon,
    alertsAsOf: location.alertsAsOf ?? null,
  } : null;
  try {
    // Older installs have IDs but no validity metadata. Recover the previous
    // period before a fresh response replaces the saved alert components.
    const previous = loadSavedAlerts(location);
    if (location.alertsAsOf === undefined && previous) {
      await syncSafetyCheckIns(location, {
        alerts: applyThresholds(
          previous.alerts.filter((alert) => !isWorldwideAlert(alert)),
          location.watch,
        ).shown,
        errors: ["Saved coverage may be incomplete"],
        alertIdsAtStart,
        asOf: previous.asOf,
      }, () => refreshIsCurrent(generation, setup));
    }
    // A snapshot: another tab can change the location while the feeds answer.
    const { lat, lon, watch } = location;
    const {
      alerts,
      errors,
      missing,
      failed,
      noaaCompletionOrder,
      feedCoverage,
      feedOrder,
    } = await fetchAlerts({
      lat,
      lon,
      watch: { radiusKm: watch?.radiusKm ?? null },
    });
    if (!refreshIsCurrent(generation, setup)) return;
    if (failed) {
      await showAlertResult(location, savedResult(location, errors), alertIdsAtStart, generation, setup, watchChange);
      return;
    }
    const asOf = new Date().toISOString();
    await saveAlerts(location, { alerts, asOf, missing, feedCoverage, feedOrder }, locations);
    if (!refreshIsCurrent(generation, setup)) return;
    const saved = loadSavedAlerts(location);
    const useSavedSnapshot = cacheIncludesFeeds(saved, feedCoverage, feedOrder);
    const newer = newerCachedFeeds(saved, feedCoverage, feedOrder);
    const displayAlerts = alertsWithNewerCachedFeeds(alerts, saved, newer);
    await showAlertResult(location, {
      status: "ready",
      alerts: displayAlerts,
      errors,
      stale: false,
      asOf,
      missing,
      noaaCompletionOrder,
      feedCoverage: {
        ...feedCoverage,
        ...Object.fromEntries([...newer].map((source) => [source, savedFeedTime(saved, source)])),
      },
      feedOrder: Object.fromEntries(Object.keys(feedCoverage).flatMap((source) => {
        const order = newer.has(source) ? saved.feedOrder?.[source] : feedOrder[source];
        return Number.isSafeInteger(order) ? [[source, order]] : [];
      })),
      checkInSource: useSavedSnapshot
        ? { ...saved, errors }
        : partialCheckInSource({
            alerts: displayAlerts,
            saved,
            newer,
            errors,
            asOf,
            missing,
            feedCoverage,
            feedOrder,
          }),
    }, alertIdsAtStart, generation, setup, watchChange);
  } catch (error) {
    if (!refreshIsCurrent(generation, setup)) return;
    await showAlertResult(
      location,
      savedResult(location, [`Could not load alerts: ${errorMessage(error)}`]),
      alertIdsAtStart,
      generation,
      setup,
      watchChange,
    );
  }
}

async function loadWeatherFor(location, generation, setup) {
  if (!refreshIsCurrent(generation, setup)) return;
  weatherResults.set(location.id, {
    status: "loading",
    weather: null,
    error: null,
  });
  try {
    const weather = await fetchWeather(location);
    if (!refreshIsCurrent(generation, setup)) return;
    weatherResults.set(location.id, { status: "ready", weather, error: null });
  } catch (error) {
    if (!refreshIsCurrent(generation, setup)) return;
    weatherResults.set(location.id, {
      status: "error",
      weather: null,
      error: errorMessage(error),
    });
  }
  render();
}

function loadAllWeather(generation, setup) {
  if (!refreshIsCurrent(generation, setup)) return Promise.resolve();
  for (const location of locations) {
    weatherResults.set(location.id, {
      status: "loading",
      weather: null,
      error: null,
    });
  }
  render();
  return Promise.all(
    locations.map((location) => loadWeatherFor(location, generation, setup)),
  );
}

function loadAllAlerts(generation, setup) {
  if (!refreshIsCurrent(generation, setup)) return Promise.resolve();
  for (const location of locations) {
    results.set(location.id, { status: "loading", alerts: [], errors: [] });
  }
  render();
  return Promise.all(
    locations.map((location) => loadAlertsFor(location, generation, setup)),
  );
}

countryFilter.addEventListener("change", () => {
  filters.country = countryFilter.value;
  filterLabels.country = "";
  const available = placeOptions(cityPool(filters.country), "city");
  if (filters.city && !available.some((option) => option.key === filters.city)) {
    filters.city = "";
    filterLabels.city = "";
  }
  syncFiltersToUrl();
  render();
});

cityFilter.addEventListener("change", () => {
  filters.city = cityFilter.value;
  filterLabels.city = "";
  syncFiltersToUrl();
  render();
});

severityChips.addEventListener("change", () => {
  const chosen = new Set(
    [...severityChips.querySelectorAll("input[type=checkbox]:checked")].map(
      (input) => input.value,
    ),
  );
  filters.severity = severityOptions()
    .map((option) => option.key)
    .filter((key) => chosen.has(key));
  syncFiltersToUrl();
  render();
});

worldwideToggle.addEventListener("click", () => {
  filters.worldwide = !filters.worldwide;
  syncFiltersToUrl();
  render();
});

clearFiltersButton.addEventListener("click", () => {
  filters.country = "";
  filters.city = "";
  filters.severity = [];
  filters.worldwide = true;
  filterLabels.country = "";
  filterLabels.city = "";
  syncFiltersToUrl();
  render();
});

/**
 * Reloads every feed and keeps the reader posted: the button says what it is
 * doing while the requests are in flight, then the status says how fresh the
 * alerts on screen are.
 */
async function refreshEverything() {
  refreshGeneration += 1;
  const generation = refreshGeneration;
  const setup = setupGeneration;
  if (locations.length === 0) {
    refreshing = false;
    refreshButton.disabled = true;
    refreshButton.textContent = "Refresh alerts";
    refreshStatus.textContent = "";
    results.clear();
    weatherResults.clear();
    render();
    return;
  }
  refreshing = true;
  refreshButton.disabled = true;
  refreshButton.textContent = "Refreshing\u2026";
  refreshStatus.textContent = "Refreshing alerts and weather\u2026";
  try {
    await Promise.all([
      loadAllAlerts(generation, setup),
      loadAllWeather(generation, setup),
    ]);
    if (
      generation !== refreshGeneration ||
      setup !== setupGeneration
    ) {
      return;
    }
    if (locations.every((location) => resultFor(location).stale)) {
      refreshStatus.textContent = "Not updated: no alert feed could be reached";
      return;
    }
    const updatedAt = new Date();
    const time = document.createElement("time");
    time.dateTime = updatedAt.toISOString();
    time.textContent = updatedAt.toLocaleTimeString();
    refreshStatus.replaceChildren("Updated ", time);
  } catch {
    if (generation === refreshGeneration && setup === setupGeneration) {
      refreshStatus.textContent = "Refresh failed";
    }
  } finally {
    if (generation === refreshGeneration && setup === setupGeneration) {
      refreshing = false;
      refreshButton.disabled = locations.length === 0;
      refreshButton.textContent = "Refresh alerts";
    }
  }
}

refreshButton.addEventListener("click", () => {
  refreshEverything();
});

// Timers sleep with the device, so catch up when the page is looked at again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") render();
});
window.addEventListener("scroll", rememberVisibleAlerts, { passive: true });
window.addEventListener("resize", rememberVisibleAlerts);
setInterval(updateCountdowns, 30_000);

followOtherTabs(
  () => locations,
  (setupChanged) => {
    if (setupChanged) {
      setupGeneration += 1;
      refreshEverything();
    }
    // Also after a removal, which can leave nothing to refresh.
    render();
  },
);

const backgroundLocations = loadLocationsStrict();
if (backgroundLocations !== null) {
  savePlaces().catch(() => {
    // Without IndexedDB there is no background check to prepare.
  });
}
readFiltersFromUrl();
render();
syncFiltersToUrl();
refreshEverything();
