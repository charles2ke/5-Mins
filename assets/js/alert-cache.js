import { severityRank } from "./alerts.js";
import { mergeAlerts, refreshMergedAlert } from "./merge.js";

/**
 * The alerts of the last successful refresh, kept so an offline reader sees
 * what was known and when. They are always shown with their age and never as
 * live alerts.
 */
const STORAGE_KEY = "5-mins.alerts.v1";
/** Older results say nothing about a week that has passed since. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readAll(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * `{ alerts, asOf, missing }` for a location, or null when nothing usable.
 * `missing` names the feeds the saved alerts say nothing about. Alerts that
 * were saved for other coordinates do not count.
 */
export function loadSavedAlerts(location, storage = globalThis.localStorage) {
  const saved = readAll(storage);
  const entry = Object.hasOwn(saved, location.id)
    ? saved[location.id]
    : null;
  const defaultAsOf = Number.isFinite(Date.parse(entry?.coverageAsOf))
    ? entry.coverageAsOf
    : entry?.asOf;
  if (!Array.isArray(entry?.alerts) ||
      !(Date.now() - Date.parse(defaultAsOf) <= MAX_AGE_MS)) return null;
  if (entry.lat !== location.lat || entry.lon !== location.lon) return null;
  if (!Object.hasOwn(entry ?? {}, "radiusKm")) return null;
  if (entry.radiusKm !== (location.watch?.radiusKm ?? null)) {
    return null;
  }
  const missing = new Set(Array.isArray(entry.missing) ? entry.missing : []);
  const expired = new Set();
  const retainedTimes = [defaultAsOf];
  for (const [name, value] of Object.entries(entry.feedCoverage ?? {})) {
    if (missing.has(name)) continue;
    const time = Number.isFinite(Date.parse(value)) ? value : entry.asOf;
    if (Date.now() - Date.parse(time) > MAX_AGE_MS) {
      expired.add(name);
      missing.add(name);
    } else {
      retainedTimes.push(time);
    }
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
  return {
    alerts,
    asOf: retainedTimes.reduce((a, b) => Date.parse(a) <= Date.parse(b) ? a : b),
    missing: [...missing],
  };
}

/**
 * Saves the alerts just loaded for `location` and forgets the ones of
 * locations that are not in `locations` any more.
 *
 * `missing` names the feeds that did not answer. What was saved from them
 * earlier is kept, so a warning is not lost because its feed failed once.
 * `asOf` is the oldest retained feed coverage, including empty responses.
 */
export function saveAlerts(
  location,
  { alerts, asOf, missing = [] },
  locations,
  storage = globalThis.localStorage,
) {
  const previous = readAll(storage);
  const kept = locations
    .filter(({ id }) => Object.hasOwn(previous, id))
    .map(({ id }) => [id, previous[id]]);
  const earlier = missing.length > 0 ? loadSavedAlerts(location, storage) : null;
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
  );
  const missingFromCache = earlier
    ? missing.filter(
        (name) => earlier.missing.includes(name) || ambiguousMissing.has(name),
      )
    : missing;
  // Successful feeds share this refresh's time, even when they return no
  // alerts. Only failed, previously covered feeds need individual exceptions.
  // Older entries have no exceptions, so their aggregate age is a conservative
  // starting point for every feed they covered.
  const priorEntry = earlier ? previous[location.id] : null;
  const priorDefault = Number.isFinite(Date.parse(priorEntry?.coverageAsOf))
    ? priorEntry.coverageAsOf
    : earlier?.asOf;
  const feedCoverage = Object.fromEntries(
    missing
      .filter((name) => earlier && !missingFromCache.includes(name))
      .map((name) => {
        const time = Object.hasOwn(priorEntry?.feedCoverage ?? {}, name)
          ? priorEntry.feedCoverage[name]
          : priorDefault;
        return [
          name,
          Number.isFinite(Date.parse(time)) ? time : earlier.asOf,
        ];
      }),
  );
  const oldest = [asOf, ...Object.values(feedCoverage)].reduce((a, b) =>
    Date.parse(a) <= Date.parse(b) ? a : b,
  );
  const entry = {
    alerts: [
      ...mergeAlerts([...currentComponents, ...carried, ...legacyCarried]),
    ].sort((a, b) => severityRank(a.severity) - severityRank(b.severity)),
    asOf: oldest,
    coverageAsOf: asOf,
    feedCoverage,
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
