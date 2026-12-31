import { isHazard } from "./hazards.js?v=20261231";
import { withStorageLock } from "./storage-lock.js?v=20261231";

const STORAGE_KEY = "5-mins.locations.v1";
const WRITE_LOCK_DB = "5-mins";
const WRITE_LOCK_STORE = "background";
const CHECK_IN_WRITE_LOCK = "check-ins";

function createId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function hasFiniteCoordinateInput(value) {
  return (
    (typeof value === "number" ||
      (typeof value === "string" && value.trim() !== "")) &&
    Number.isFinite(Number(value))
  );
}

/** Returns an ISO timestamp, or null when the value is missing or unusable. */
function normaliseTimestamp(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Severities a location can ask for as a minimum, worst first. */
export const MIN_SEVERITIES = ["Extreme", "Severe", "Moderate", "Minor"];
export const MIN_RADIUS_KM = 10;
export const MAX_RADIUS_KM = 5000;

/**
 * What a location wants to hear about. Unusable values fall back to the
 * default, which is every alert within the normal radius of each feed:
 * `radiusKm` null, `minSeverity` "" and `hazards` empty.
 */
export function normaliseWatch(input) {
  const radius = input?.radiusKm;
  return {
    radiusKm:
      isFiniteNumber(radius) && radius >= MIN_RADIUS_KM && radius <= MAX_RADIUS_KM
        ? radius
        : null,
    minSeverity: MIN_SEVERITIES.includes(input?.minSeverity)
      ? input.minSeverity
      : "",
    hazards: Array.isArray(input?.hazards)
      ? [...new Set(input.hazards.filter(isHazard))]
      : [],
    // Notifications for this place stay on screen until they are dismissed.
    critical: input?.critical === true,
  };
}

/**
 * Validates and normalises a location. City and country are optional and are
 * what the home page filters use. Throws when the input is unusable.
 */
export function normaliseLocation(input) {
  const name = String(input.name ?? "").trim();
  const city = String(input.city ?? "").trim().replace(/\s+/g, " ");
  const country = String(input.country ?? "").trim().replace(/\s+/g, " ");
  const lat = Number(input.lat);
  const lon = Number(input.lon);

  if (!name) {
    throw new Error("A location name is required.");
  }
  if (!isFiniteNumber(lat) || lat < -90 || lat > 90) {
    throw new Error("Latitude must be a number between -90 and 90.");
  }
  if (!isFiniteNumber(lon) || lon < -180 || lon > 180) {
    throw new Error("Longitude must be a number between -180 and 180.");
  }

  return {
    id: input.id || createId(),
    name,
    city,
    country,
    lat,
    lon,
    watch: normaliseWatch(input.watch),
    people: Array.isArray(input.people)
      ? input.people.flatMap((person) => {
          try {
            return [normalisePerson(person)];
          } catch {
            return [];
          }
        })
      : [],
    // Ids of the alerts already seen for this location, so that a newly
    // triggered alert can ask everybody to check in again.
    alertIds: Array.isArray(input.alertIds)
      ? input.alertIds.filter((id) => typeof id === "string")
      : [],
    ...(typeof input.alertWatchChange === "string" ? {
      alertWatchChange: input.alertWatchChange,
    } : {}),
    ...(Number.isFinite(input.alertsAsOf) ? {
      alertsAsOf: input.alertsAsOf,
      alertValidity: Object.fromEntries(
        Object.entries(input.alertValidity ?? {}).filter(([id, until]) =>
          typeof id === "string" && (until === null || Number.isFinite(until)),
        ),
      ),
      ...(input.alertFeedVersions && typeof input.alertFeedVersions === "object" ? {
        alertFeedVersions: structuredClone(input.alertFeedVersions),
      } : {}),
      ...(input.alertIdVersions && typeof input.alertIdVersions === "object" ? {
        alertIdVersions: structuredClone(input.alertIdVersions),
      } : {}),
    } : {}),
  };
}

/**
 * Validates and normalises a person. Throws when the input is unusable.
 */
export function normalisePerson(input) {
  const name = String(input.name ?? "").trim();
  const contact = String(input.contact ?? "").trim();

  if (!name) {
    throw new Error("A name is required.");
  }
  if (!contact) {
    throw new Error("An email address or phone number is required.");
  }

  return {
    id: input.id || createId(),
    name,
    contact,
    // When the person last marked themselves safe, or null when they have not.
    safeAt: normaliseTimestamp(input.safeAt),
  };
}

export function loadLocations(storage = globalThis.localStorage) {
  let raw = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return [];
  }
  if (!raw) {
    return [];
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }

  const locations = [];
  for (const entry of parsed) {
    try {
      locations.push(normaliseLocation(entry));
    } catch {
      // Skip entries that no longer match the expected shape.
    }
  }
  return locations;
}

/**
 * Reads locations only when the stored list can be trusted as a whole.
 * Saved coordinates accept the same finite numeric inputs as normalisation,
 * but reject values such as null or booleans that Number() would coerce.
 * Returns null when storage is missing, unreadable, or invalid, so callers do
 * not mistake a failed read for an intentionally empty watch list.
 */
export function loadLocationsStrict(storage) {
  let raw;
  try {
    raw = (storage ?? globalThis.localStorage).getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const locations = [];
  for (const entry of parsed) {
    if (
      !hasFiniteCoordinateInput(entry?.lat) ||
      !hasFiniteCoordinateInput(entry?.lon)
    ) {
      return null;
    }
    try {
      locations.push(normaliseLocation(entry));
    } catch {
      return null;
    }
  }
  return locations;
}

/** Returns whether the location list was written to storage. */
export function saveLocations(locations, storage) {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target.setItem(STORAGE_KEY, JSON.stringify(locations));
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs a synchronous localStorage update inside a serialized IndexedDB
 * readwrite transaction. The first request callback waits for other tabs'
 * transactions on this store to finish before reading and writing the list.
 */
async function withCheckInWriteLock(change) {
  return withStorageLock(WRITE_LOCK_DB, WRITE_LOCK_STORE, CHECK_IN_WRITE_LOCK, change);
}

function compareFeedVersion(a, b) {
  if (!a || !b || !Number.isFinite(a.time) || !Number.isFinite(b.time)) return null;
  if (a.time !== b.time) return a.time < b.time ? -1 : 1;
  return Number.isSafeInteger(a.order) && Number.isSafeInteger(b.order)
    ? Math.sign(a.order - b.order) : 0;
}

function coversVersions(coverage, versions) {
  return Object.entries(versions ?? {}).every(([source, version]) => {
    const comparison = compareFeedVersion(coverage[source], version);
    return comparison !== null && comparison >= 0;
  });
}

/**
 * Reconciles active periods under the same lock as check-ins. A null end means
 * the source still lists the event as open. Retirement uses shared validity,
 * never a tab's older feed snapshot. A cached result for a pending watch change
 * may only add groups, without replacing newer feed metadata.
 */
export async function reconcileCheckInAlerts(
  locationId,
  result = null,
  isStillCurrent = null,
  storage = globalThis.localStorage,
) {
  const snapshot = result ? structuredClone(result) : null;
  try {
    return await withCheckInWriteLock(() => {
      if (isStillCurrent && !isStillCurrent()) return null;
      const locations = loadLocations(storage);
      const target = locations.find(({ id }) => id === locationId);
      if (!target) return null;
      const before = JSON.stringify(target);
      const now = Date.now();
      const validity = target.alertValidity ?? {};
      const known = new Set(target.alertIds.filter((id) =>
        !Object.hasOwn(validity, id) || validity[id] === null || validity[id] > now,
      ));
      target.alertIds = [...known];
      const currentWatchChange = snapshot?.watchChange &&
        snapshot.watchChange.token === target.alertWatchChange &&
        JSON.stringify(snapshot.watchChange.watch) === JSON.stringify(target.watch) &&
        snapshot.watchChange.lat === target.lat && snapshot.watchChange.lon === target.lon;
      const fresh = snapshot && snapshot.asOf >= (target.alertsAsOf ?? -Infinity);
      const staleFeeds = snapshot?.feedVersions && target.alertFeedVersions &&
        !coversVersions(snapshot.feedVersions, target.alertFeedVersions);
      const cachedWatchChange = (!fresh || staleFeeds) && snapshot?.cached && currentWatchChange &&
        snapshot.watchChange.alertsAsOf === (target.alertsAsOf ?? null);
      const additiveWatchChange = cachedWatchChange;
      if (snapshot?.retireGroups) {
        const versions = target.alertIdVersions ?? {};
        for (const group of snapshot.retireGroups) {
          for (const id of group.ids) {
            const sourcesCurrent = (group.sources ?? []).every((source) => {
              const prior = target.alertFeedVersions?.[source];
              if (!prior) return true;
              const comparison = compareFeedVersion(snapshot.feedVersions?.[source], prior);
              return comparison !== null && comparison >= 0;
            });
            if (Object.hasOwn(validity, id) && validity[id] === group.expectedUntil &&
                sourcesCurrent &&
                (versions[id]
                  ? coversVersions(snapshot.feedVersions ?? {}, versions[id])
                  : snapshot.asOf >= (target.alertsAsOf ?? -Infinity))) {
              known.delete(id);
              delete validity[id];
              delete versions[id];
            }
          }
        }
        target.alertIds = [...known];
        target.alertValidity = Object.fromEntries([...known]
          .filter((id) => Object.hasOwn(validity, id)).map((id) => [id, validity[id]]));
      } else if (snapshot?.feedVersions && !cachedWatchChange &&
          (target.alertFeedVersions || fresh)) {
        const incoming = snapshot.feedVersions;
        const previousFeeds = target.alertFeedVersions ?? {};
        const versions = target.alertIdVersions ?? {};
        const previouslyVersioned = Boolean(target.alertFeedVersions);
        const eligible = (group) => {
          const sources = group.sources ?? [];
          if (!sources.length || sources.some((source) => {
            const comparison = compareFeedVersion(incoming[source], previousFeeds[source]);
            return !incoming[source] || (previousFeeds[source] && (comparison === null || comparison < 0));
          })) return false;
          if (!previouslyVersioned && !fresh) return false;
          return group.ids.every((id) => coversVersions(incoming, versions[id]));
        };
        const accepted = snapshot.groups.filter(eligible);
        const active = accepted.filter(({ until }) => until === null || until > now);
        const uncovered = snapshot.groups.filter((group) =>
          snapshot.cached && group.sources?.length &&
          group.sources.some((source) => !incoming[source]) &&
          group.sources.every((source) => {
            if (!incoming[source]) return !previousFeeds[source];
            if (!previousFeeds[source]) return true;
            const comparison = compareFeedVersion(incoming[source], previousFeeds[source]);
            return comparison !== null && comparison >= 0;
          }) &&
          group.ids.every((id) => !known.has(id)) &&
          (group.until === null || group.until > now),
        );
        active.push(...uncovered);
        if (active.some(({ ids }) => ids.every((id) => !known.has(id)))) {
          for (const person of target.people) person.safeAt = null;
        }
        const activeIds = new Set(active.flatMap(({ ids }) => ids));
        const endedIds = new Set(accepted.filter(({ until }) => until !== null && until <= now)
          .flatMap(({ ids }) => ids).filter((id) => !activeIds.has(id)));
        const baseline = new Set(snapshot.alertIdsAtStart);
        for (const id of known) {
          if (activeIds.has(id)) continue;
          const covered = versions[id]
            ? coversVersions(incoming, versions[id])
            : fresh && (!previouslyVersioned ||
              (!snapshot.partial && coversVersions(incoming, previousFeeds)));
          if (endedIds.has(id) || (!snapshot.partial && baseline.has(id) && covered)) {
            known.delete(id);
            delete validity[id];
            delete versions[id];
          }
        }
        for (const id of activeIds) {
          const groups = active.filter((group) => group.ids.includes(id));
          const ends = groups.map(({ until }) => until);
          known.add(id);
          validity[id] = ends.includes(null) ? null : Math.max(...ends);
          const sources = [...new Set(groups.flatMap(({ sources }) => sources))];
          if (sources.every((source) => incoming[source])) {
            versions[id] = Object.fromEntries(sources.map((source) => [source, incoming[source]]));
          }
        }
        target.alertIds = [...known];
        target.alertValidity = Object.fromEntries([...known]
          .filter((id) => Object.hasOwn(validity, id)).map((id) => [id, validity[id]]));
        target.alertIdVersions = versions;
        target.alertFeedVersions = { ...previousFeeds };
        for (const [source, version] of Object.entries(incoming)) {
          const comparison = compareFeedVersion(version, previousFeeds[source]);
          if (!previousFeeds[source] || (comparison !== null && comparison >= 0)) {
            target.alertFeedVersions[source] = version;
          }
        }
        target.alertsAsOf = Math.max(target.alertsAsOf ?? 0, snapshot.asOf);
        if (currentWatchChange && !staleFeeds) delete target.alertWatchChange;
      } else if ((!snapshot?.feedVersions && (fresh || cachedWatchChange)) ||
          (cachedWatchChange)) {
        const active = snapshot.groups.filter(({ until }) => until === null || until > now);
        const triggered = active.some(({ ids }) => ids.every((id) => !known.has(id)));
        if (triggered) {
          for (const person of target.people) person.safeAt = null;
        }
        const current = new Set(active.flatMap(({ ids }) => ids));
        const baseline = new Set(snapshot.alertIdsAtStart);
        const ended = new Set(snapshot.groups
          .filter(({ until }) => until !== null && until <= now)
          .flatMap(({ ids }) => ids)
          .filter((id) => !current.has(id)));
        // Preserve additions another tab made after this refresh began.
        for (const id of known) {
          if (additiveWatchChange || ((snapshot.partial || !baseline.has(id)) && !ended.has(id))) {
            current.add(id);
          }
        }
        target.alertIds = [...current];
        target.alertValidity = Object.fromEntries(
          [...current].filter((id) => Object.hasOwn(validity, id))
            .map((id) => [id, validity[id]]),
        );
        for (const id of new Set(active.flatMap((group) => group.ids))) {
          if (additiveWatchChange && known.has(id)) continue;
          const ends = active.filter((group) => group.ids.includes(id))
            .map(({ until }) => until);
          target.alertValidity[id] = ends.includes(null) ? null : Math.max(...ends);
        }
        if (!additiveWatchChange) target.alertsAsOf = snapshot.asOf;
        if (currentWatchChange && !staleFeeds) delete target.alertWatchChange;
      }
      if (JSON.stringify(target) === before) return target;
      return saveLocations(locations, storage) ? target : null;
    });
  } catch {
    return null;
  }
}

/**
 * Stores only what the home page changes about a location: the alerts seen and
 * who is safe. The rest is read again first, so a page that has been open for
 * a while never undoes what was set up or imported in another tab. The
 * IndexedDB transaction serializes read/modify/write cycles across tabs.
 */
export async function saveCheckIns(
  location,
  storage = globalThis.localStorage,
  changedPersonId = null,
  clearCheckIns = false,
  syncAlertIds = false,
  previousAlertIds = null,
  resetAlertGroups = null,
  isStillCurrent = null,
  expectedAlertIds = null,
) {
  const snapshot = {
    id: location.id,
    alertIds: Array.isArray(location.alertIds) ? [...location.alertIds] : location.alertIds,
    people: Array.isArray(location.people)
      ? location.people.map(({ id, safeAt }) => ({ id, safeAt }))
      : [],
  };
  const previousIds = Array.isArray(previousAlertIds)
    ? [...previousAlertIds]
    : previousAlertIds;
  const resetGroups = Array.isArray(resetAlertGroups)
    ? resetAlertGroups.map((ids) => [...ids])
    : resetAlertGroups;
  const expectedIds = Array.isArray(expectedAlertIds)
    ? expectedAlertIds.filter((id) => typeof id === "string")
    : null;

  try {
    return await withCheckInWriteLock(() => {
      if (typeof isStillCurrent === "function" && !isStillCurrent()) return null;
      const stored = loadLocations(storage);
      const target = stored.find(({ id }) => id === snapshot.id);
      if (!target) return null;
      if (expectedIds) {
        const freshIds = new Set(target.alertIds);
        const expected = new Set(expectedIds);
        if (
          freshIds.size !== expected.size ||
          [...expected].some((id) => !freshIds.has(id))
        ) {
          return null;
        }
      }
      const freshTargetIds = new Set(target.alertIds);
      if (syncAlertIds && Array.isArray(snapshot.alertIds)) {
        const desiredIds = snapshot.alertIds.filter((id) => typeof id === "string");
        const baselineIds = Array.isArray(previousIds)
          ? previousIds.filter((id) => typeof id === "string")
          : desiredIds;
        const baseline = new Set(baselineIds);
        // IDs added by another tab after the refresh snapshot are concurrent
        // additions. Everything removed from a complete feed result stays removed.
        const concurrentIds = target.alertIds
          .filter((id) => typeof id === "string" && !baseline.has(id));
        target.alertIds = [...new Set([...desiredIds, ...concurrentIds])];
      }

      let shouldClear = clearCheckIns;
      if (clearCheckIns && Array.isArray(resetGroups)) {
        shouldClear = resetGroups.some((ids) =>
          !ids.some((id) => freshTargetIds.has(id)),
        );
      } else if (clearCheckIns && syncAlertIds) {
        const desiredIds = new Set(snapshot.alertIds);
        shouldClear = [...desiredIds].some((id) => !freshTargetIds.has(id));
      }

      if (shouldClear) {
        for (const person of target.people) person.safeAt = null;
      }

      for (const person of target.people) {
        const known = snapshot.people.find(({ id }) => id === person.id);
        if (known && changedPersonId === person.id) person.safeAt = known.safeAt;
      }
      return saveLocations(stored, storage) ? target : null;
    });
  } catch {
    return null;
  }
}

function setupOf(locations) {
  return JSON.stringify(locations, (key, value) =>
    ["alertIds", "safeAt", "alertValidity", "alertsAsOf", "alertWatchChange",
      "alertFeedVersions", "alertIdVersions"].includes(key) ? undefined : value,
  );
}

/**
 * Brings `locations` in line with what another tab stored. Known entries are
 * updated in place, as the page may hold on to them. Returns true when more
 * than the check-ins changed.
 */
function syncLocations(locations) {
  const before = setupOf(locations);
  const next = loadLocations().map((fresh) => {
    const known = locations.find(({ id }) => id === fresh.id);
    if (!known) return fresh;
    if (!fresh.alertWatchChange) delete known.alertWatchChange;
    const people = fresh.people.map((person) =>
      Object.assign(known.people.find(({ id }) => id === person.id) ?? {}, person),
    );
    return Object.assign(known, fresh, { people });
  });
  locations.splice(0, locations.length, ...next);
  return setupOf(locations) !== before;
}

/**
 * Follows changes made in other tabs. `getLocations` returns the list to keep
 * up to date and `onChange` is told whether more than the check-ins changed.
 */
export function followOtherTabs(getLocations, onChange) {
  const sync = () => onChange(syncLocations(getLocations()));
  window.addEventListener("storage", (event) => {
    // The key is null when everything was cleared.
    if (event.key === STORAGE_KEY || event.key === null) sync();
  });
  // A page restored by the back button missed the events in between.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) sync();
  });
}

export { STORAGE_KEY };
