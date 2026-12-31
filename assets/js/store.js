import { isHazard } from "./hazards.js";
import { withStorageLock } from "./storage-lock.js";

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
    ...(Number.isFinite(input.alertsAsOf) ? {
      alertsAsOf: input.alertsAsOf,
      alertValidity: Object.fromEntries(
        Object.entries(input.alertValidity ?? {}).filter(([id, until]) =>
          typeof id === "string" && (until === null || Number.isFinite(until)),
        ),
      ),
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

/**
 * Reconciles active periods under the same lock as check-ins. A null end means
 * the source still lists the event as open. Retirement uses shared validity,
 * never a tab's older feed snapshot.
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
      if (snapshot && snapshot.asOf >= (target.alertsAsOf ?? -Infinity)) {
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
          if ((snapshot.partial || !baseline.has(id)) && !ended.has(id)) current.add(id);
        }
        target.alertIds = [...current];
        target.alertValidity = Object.fromEntries(
          [...current].filter((id) => Object.hasOwn(validity, id))
            .map((id) => [id, validity[id]]),
        );
        for (const id of new Set(active.flatMap((group) => group.ids))) {
          const ends = active.filter((group) => group.ids.includes(id))
            .map(({ until }) => until);
          target.alertValidity[id] = ends.includes(null) ? null : Math.max(...ends);
        }
        target.alertsAsOf = snapshot.asOf;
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
    ["alertIds", "safeAt", "alertValidity", "alertsAsOf"].includes(key) ? undefined : value,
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
