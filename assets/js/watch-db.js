import { loadLocationsStrict, STORAGE_KEY } from "./store.js?v=20261231";

/**
 * What the background check needs, in IndexedDB because a service worker
 * cannot read localStorage: where to look (never the people or their
 * contacts) and which alerts the reader already knows about.
 */
const DB_NAME = "5-mins";
const STORE = "background";
/** Long enough to outlive every alert the feeds return. */
const SEEN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Replaces the value of `key` with `change(value)` in one transaction. */
async function update(key, change) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const request = store.get(key);
      let next;
      request.onsuccess = () => {
        try {
          next = change(request.result);
          store.put(next, key);
        } catch (error) {
          reject(error);
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(next);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function read(key) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, "readonly");
      const request = transaction.objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function currentPlaces() {
  const raw = globalThis.localStorage.getItem(STORAGE_KEY);
  if (raw === null) {
    throw new Error("The saved location list is missing.");
  }

  const locations = loadLocationsStrict({ getItem: () => raw });
  if (locations === null) {
    throw new Error("The saved location list is missing or invalid.");
  }
  return locations.map(({ id, name, lat, lon, watch }) => ({
    id,
    name,
    lat,
    lon,
    watch,
  }));
}

export function savePlaces() {
  // Read the canonical list only once this tab has its IndexedDB write
  // transaction. Older tabs therefore cannot reapply a captured snapshot.
  return update("places", currentPlaces);
}

export async function loadPlaces() {
  return (await read("places")) ?? [];
}

function seenKey(placeId, alertId) {
  return `${placeId}|${alertId}`;
}

function startsNewPeriod(activeUntil, updatedAt, now) {
  return (
    Number.isFinite(activeUntil) &&
    activeUntil <= now &&
    (updatedAt === undefined || updatedAt >= activeUntil)
  );
}

function isStalePriorPeriod(previous, activeUntil, now) {
  return (
    Number.isFinite(activeUntil) &&
    activeUntil <= now &&
    (previous?.activeUntil === Number.POSITIVE_INFINITY ||
      (Number.isFinite(previous?.activeUntil) &&
        previous.activeUntil > now &&
        activeUntil < previous.activeUntil))
  );
}

/**
 * Remembers `[placeId, alertId, rank, activeUntil, updatedAt]` entries. Older
 * callers may still provide only the first three values.
 */
export function markSeen(entries, now = Date.now()) {
  return update("seen", (seen) => {
    const next = new Map(
      [...(seen ?? [])].filter(([, entry]) => now - entry.at < SEEN_MAX_AGE_MS),
    );
    for (const [placeId, alertId, rank, activeUntil, updatedAt] of entries) {
      const key = seenKey(placeId, alertId);
      const previous = next.get(key);
      if (isStalePriorPeriod(previous, activeUntil, now)) continue;
      const hasPeriodData =
        activeUntil !== undefined || updatedAt !== undefined;
      const newPeriod =
        previous &&
        hasPeriodData &&
        startsNewPeriod(previous.activeUntil, updatedAt, now);
      const newerSnapshot =
        newPeriod ||
        (hasPeriodData &&
          (updatedAt === undefined
            ? previous?.updatedAt === undefined
            : previous?.updatedAt === undefined ||
              updatedAt >= previous.updatedAt));
      next.set(key, {
        rank: previous
          ? newPeriod
            ? rank
            : Math.min(rank, previous.rank)
          : rank,
        at: now,
        ...(newerSnapshot && activeUntil !== undefined
          ? { activeUntil }
          : previous?.activeUntil !== undefined
            ? { activeUntil: previous.activeUntil }
            : {}),
        ...(newerSnapshot && updatedAt !== undefined
          ? { updatedAt }
          : previous?.updatedAt !== undefined
            ? { updatedAt: previous.updatedAt }
            : {}),
      });
    }
    return next;
  });
}

/** Returns `(placeId, alertId, updated) => rank`, `Infinity` when unseen. */
export async function loadSeen() {
  const seen = (await read("seen")) ?? new Map();
  return (placeId, alertId, updated) => {
    const entry = seen.get(seenKey(placeId, alertId));
    const updatedAt = Date.parse(updated);
    if (
      entry &&
      startsNewPeriod(
        entry.activeUntil,
        Number.isFinite(updatedAt) ? updatedAt : undefined,
        Date.now(),
      )
    ) {
      return Number.POSITIVE_INFINITY;
    }
    return entry?.rank ?? Number.POSITIVE_INFINITY;
  };
}

/** Orders feed completions across tabs and service workers, independently of time. */
export async function nextCoverageOrder() {
  let timer;
  try {
    return await Promise.race([
      update("coverage-order", (order) =>
        Number.isSafeInteger(order) && order >= 0 ? order + 1 : 1,
      ),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Coverage order timed out.")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
