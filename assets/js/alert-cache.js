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
  const age = Date.now() - Date.parse(entry?.asOf);
  if (!Array.isArray(entry?.alerts) || !(age <= MAX_AGE_MS)) return null;
  if (entry.lat !== location.lat || entry.lon !== location.lon) return null;
  if (!Object.hasOwn(entry ?? {}, "radiusKm")) return null;
  if (entry.radiusKm !== (location.watch?.radiusKm ?? null)) {
    return null;
  }
  return {
    alerts: entry.alerts.map((alert) => refreshMergedAlert(alert)),
    asOf: entry.asOf,
    missing: Array.isArray(entry.missing) ? entry.missing : [],
  };
}

/**
 * Saves the alerts just loaded for `location` and forgets the ones of
 * locations that are not in `locations` any more.
 *
 * `missing` names the feeds that did not answer. What was saved from them
 * earlier is kept, so a warning is not lost because its feed failed once, and
 * `asOf` then stays at that earlier time: the age of the oldest part.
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
  const hasStaleCoverage =
    earlier && missing.some((name) => !earlier.missing.includes(name));
  const entry = {
    alerts: [
      ...mergeAlerts([...currentComponents, ...carried, ...legacyCarried]),
    ].sort((a, b) => severityRank(a.severity) - severityRank(b.severity)),
    asOf: hasStaleCoverage ? earlier.asOf : asOf,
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
