import { severityRank } from "./alerts.js?v=20261231";
import { mergeAlerts, refreshMergedAlert } from "./merge.js?v=20261231";
import { withStorageLock } from "./storage-lock.js?v=20261231";

/**
 * The alerts of the last successful refresh, kept so an offline reader sees
 * what was known and when. They are always shown with their age and never as
 * live alerts.
 */
const STORAGE_KEY = "5-mins.alerts.v1";
/** Older results say nothing about a week that has passed since. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const NOAA_SOURCE = "NOAA Space Weather Prediction Center";
const timeValue = (value) => typeof value === "number" ? value : Date.parse(value);

function readAll(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * `{ alerts, asOf, missing, feedCoverage, feedOrder }` for a location, or null when
 * nothing usable. Feed times are epoch milliseconds or legacy ISO strings.
 * `missing` names the feeds the saved alerts say nothing about. Alerts that
 * were saved for other coordinates do not count.
 */
export function loadSavedAlerts(location, storage = globalThis.localStorage) {
  const saved = readAll(storage);
  const entry = Object.hasOwn(saved, location.id)
    ? saved[location.id]
    : null;
  const defaultAsOf = Number.isFinite(timeValue(entry?.coverageAsOf))
    ? entry.coverageAsOf
    : entry?.asOf;
  if (!Array.isArray(entry?.alerts) ||
      !(Date.now() - timeValue(defaultAsOf) <= MAX_AGE_MS)) return null;
  if (entry.lat !== location.lat || entry.lon !== location.lon) return null;
  if (!Object.hasOwn(entry ?? {}, "radiusKm")) return null;
  if (entry.radiusKm !== (location.watch?.radiusKm ?? null)) {
    return null;
  }
  const missing = new Set(Array.isArray(entry.missing) ? entry.missing : []);
  const expired = new Set();
  const retainedTimes = [defaultAsOf];
  const feedCoverage = {};
  for (const [name, value] of Object.entries(entry.feedCoverage ?? {})) {
    if (missing.has(name)) continue;
    const time = Number.isFinite(timeValue(value)) ? value : entry.asOf;
    if (Date.now() - timeValue(time) > MAX_AGE_MS) {
      expired.add(name);
      missing.add(name);
    } else {
      retainedTimes.push(time);
      feedCoverage[name] = time;
    }
  }
  if (!missing.has(NOAA_SOURCE) && !Object.hasOwn(feedCoverage, NOAA_SOURCE)) {
    feedCoverage[NOAA_SOURCE] = defaultAsOf;
  }
  const alerts = expired.size === 0
    ? entry.alerts.map((alert) => refreshMergedAlert(alert))
    : mergeAlerts(entry.alerts.flatMap((alert) => {
        if (Array.isArray(alert.components)) {
          return alert.components.filter((component) => !expired.has(component.source));
        }
        const sources = Array.isArray(alert.sources) && alert.sources.length > 0
          ? alert.sources.map((source) => source?.name).filter(Boolean)
          : typeof alert.source === "string" ? alert.source.split(" + ") : [];
        if (!sources.some((source) => expired.has(source))) return [alert];
        // A legacy merged card cannot be separated into its original reports.
        sources.forEach((source) => missing.add(source));
        return [];
      })).sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  for (const name of missing) delete feedCoverage[name];
  const feedOrder = Object.fromEntries(
    Object.keys(feedCoverage).flatMap((name) =>
      Number.isSafeInteger(entry.feedOrder?.[name])
        ? [[name, entry.feedOrder[name]]]
        : [],
    ),
  );
  // Missing coverage is not shown as covered, but retained components can
  // still have a known observation version for check-in reconciliation.
  const componentFeedVersions = Object.fromEntries([...missing].flatMap((name) => {
    const savedVersion = entry.componentFeedVersions?.[name];
    const value = savedVersion?.time ?? entry.feedCoverage?.[name];
    const time = timeValue(value);
    if (!Number.isFinite(time) || Date.now() - time > MAX_AGE_MS) return [];
    const order = savedVersion?.order ?? entry.feedOrder?.[name];
    return [[name, { time, ...(Number.isSafeInteger(order) ? { order } : {}) }]];
  }));
  const oldest = retainedTimes.reduce((a, b) => timeValue(a) <= timeValue(b) ? a : b);
  return {
    alerts,
    asOf: typeof oldest === "number" ? new Date(oldest).toISOString() : oldest,
    missing: [...missing],
    feedCoverage,
    feedOrder,
    componentFeedVersions,
  };
}

/**
 * Saves the alerts just loaded for `location`, leaving other locations
 * intact since another tab may have a newer location list.
 *
 * `missing` names the feeds that did not answer. What was saved from them
 * earlier is kept, so a warning is not lost because its feed failed once.
 * `asOf` is the oldest retained feed coverage, including empty responses.
 * `feedOrder` breaks equal coverage times by cross-context completion order;
 * legacy snapshots without an order use serialized save order instead.
 */
export async function saveAlerts(
  location,
  { alerts, asOf, missing = [], feedCoverage = {}, feedOrder = {} },
  locations,
  storage = globalThis.localStorage,
) {
  const query = {
    id: location.id,
    lat: location.lat,
    lon: location.lon,
    watch: { radiusKm: location.watch?.radiusKm ?? null },
  };
  // A readwrite IndexedDB transaction serializes localStorage updates across
  // tabs even in browsers without Web Locks.
  try {
    await withStorageLock("5-mins-alert-cache-lock", "locks", STORAGE_KEY, () => {
      if (
        location.id !== query.id ||
        location.lat !== query.lat ||
        location.lon !== query.lon ||
        (location.watch?.radiusKm ?? null) !== query.watch.radiusKm
      ) return;
      saveLocked(query, { alerts, asOf, missing, feedCoverage, feedOrder }, storage);
    });
  } catch {
    // Without the lock, retaining the old cache is safer than racing another tab.
  }
}

function saveLocked(location, { alerts, asOf, missing, feedCoverage: incoming, feedOrder: incomingOrder }, storage) {
  const previous = readAll(storage);
  const kept = Object.entries(previous).filter(([, entry]) => {
    const savedAt = Number.isFinite(timeValue(entry?.coverageAsOf))
      ? entry.coverageAsOf
      : entry?.asOf;
    return Date.now() - timeValue(savedAt) <= MAX_AGE_MS;
  });
  const earlier = loadSavedAlerts(location, storage);
  const priorEntry = earlier ? previous[location.id] : null;
  const priorDefault = Number.isFinite(timeValue(priorEntry?.coverageAsOf))
    ? priorEntry.coverageAsOf
    : earlier?.asOf;
  const older = Object.entries(incoming)
    .filter(([name, time]) => {
      if (!earlier || earlier.missing.includes(name)) return false;
      const priorTime = timeValue(priorEntry?.feedCoverage?.[name] ?? priorDefault);
      return timeValue(time) < priorTime ||
        (timeValue(time) === priorTime &&
          Number.isSafeInteger(incomingOrder[name]) &&
          Number.isSafeInteger(priorEntry?.feedOrder?.[name]) &&
          incomingOrder[name] < priorEntry.feedOrder[name]);
    })
    .map(([name]) => name);
  missing = [...new Set([...missing, ...older])];
  const carried = (earlier?.alerts ?? []).flatMap((alert) =>
    Array.isArray(alert.components)
      ? alert.components.filter((component) => missing.includes(component.source))
      : [],
  );
  const legacyCarried = [];
  const ambiguousMissing = new Set();
  for (const alert of earlier?.alerts ?? []) {
    if (Array.isArray(alert.components)) continue;
    const listedSources = Array.isArray(alert.sources)
      ? alert.sources.map((source) => source?.name).filter(Boolean)
      : [];
    const sources = [
      ...new Set(
        listedSources.length > 0
          ? listedSources
          : typeof alert.source === "string"
            ? alert.source.split(" + ").filter(Boolean)
            : [],
      ),
    ];
    const affected = sources.filter((name) => missing.includes(name));
    if (affected.length === 0) continue;
    if (sources.length === 1) legacyCarried.push(alert);
    else affected.forEach((name) => ambiguousMissing.add(name));
  }
  const currentComponents = alerts.flatMap((alert) =>
    Array.isArray(alert.components) ? alert.components : [alert],
  ).filter((component) => !older.includes(component.source));
  const missingFromCache = earlier
    ? missing.filter(
        (name) => earlier.missing.includes(name) || ambiguousMissing.has(name),
      )
    : missing;
  // Successful feeds share this refresh's time, even when they return no
  // alerts. Only failed, previously covered feeds need individual exceptions.
  // Older entries have no exceptions, so their aggregate age is a conservative
  // starting point for every feed they covered.
  const feedCoverage = Object.fromEntries(
    missing
      .filter((name) => earlier && !missingFromCache.includes(name))
      .map((name) => {
        const time = Object.hasOwn(priorEntry?.feedCoverage ?? {}, name)
          ? priorEntry.feedCoverage[name]
          : priorDefault;
        return [
          name,
          Number.isFinite(timeValue(time)) ? time : earlier.asOf,
        ];
      }),
  );
  for (const [name, time] of Object.entries(incoming)) {
    if (!missing.includes(name) && Number.isFinite(timeValue(time))) {
      feedCoverage[name] = time;
    }
  }
  const feedOrder = Object.fromEntries(
    Object.keys(feedCoverage).flatMap((name) => {
      const order = missing.includes(name)
        ? priorEntry?.feedOrder?.[name]
        : incomingOrder[name];
      return Number.isSafeInteger(order) ? [[name, order]] : [];
    }),
  );
  const componentFeedVersions = Object.fromEntries(missingFromCache.flatMap((name) => {
    const version = earlier?.componentFeedVersions?.[name];
    return version ? [[name, version]] : [];
  }));
  const oldest = [asOf, ...Object.values(feedCoverage)].reduce((a, b) =>
    timeValue(a) <= timeValue(b) ? a : b,
  );
  const entry = {
    alerts: [
      ...mergeAlerts([...currentComponents, ...carried, ...legacyCarried]),
    ].sort((a, b) => severityRank(a.severity) - severityRank(b.severity)),
    asOf: typeof oldest === "number" ? new Date(oldest).toISOString() : oldest,
    coverageAsOf: asOf,
    feedCoverage,
    feedOrder,
    componentFeedVersions,
    missing: missingFromCache,
    lat: location.lat,
    lon: location.lon,
    radiusKm: location.watch?.radiusKm ?? null,
  };
  try {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries([...kept, [location.id, entry]])),
    );
  } catch {
    // Storage may be unavailable or full; the alerts are still on screen.
  }
}
