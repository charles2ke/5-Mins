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
        next = change(request.result);
        store.put(next, key);
      };
      transaction.oncomplete = () => resolve(next);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export function savePlaces(locations) {
  const places = locations.map(({ id, name, lat, lon, watch }) => ({
    id,
    name,
    lat,
    lon,
    watch,
  }));
  return update("places", () => places);
}

export async function loadPlaces() {
  return (await update("places", (places) => places ?? [])) ?? [];
}

function seenKey(placeId, alertId) {
  return `${placeId}|${alertId}`;
}

/** Remembers `[placeId, alertId, rank]` entries; a lower rank is worse. */
export function markSeen(entries, now = Date.now()) {
  return update("seen", (seen) => {
    const next = new Map(
      [...(seen ?? [])].filter(([, entry]) => now - entry.at < SEEN_MAX_AGE_MS),
    );
    for (const [placeId, alertId, rank] of entries) {
      const key = seenKey(placeId, alertId);
      next.set(key, { rank: Math.min(rank, next.get(key)?.rank ?? rank), at: now });
    }
    return next;
  });
}

/** Returns `(placeId, alertId) => rank`, `Infinity` when never seen. */
export async function loadSeen() {
  const seen = await update("seen", (value) => value ?? new Map());
  return (placeId, alertId) =>
    seen.get(seenKey(placeId, alertId))?.rank ?? Number.POSITIVE_INFINITY;
}
