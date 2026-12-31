import {
  applyThresholds,
  fetchAlerts,
  isActive,
  isWorldwideAlert,
  severityRank,
} from "./alerts.js";
import { loadPlaces, loadSeen, markSeen } from "./watch-db.js";

/** Tag of the periodic background check. */
export const CHECK_TAG = "5-mins-check";

const LOWEST_NOTIFIED_RANK = severityRank("Severe");
const SEEN_REFRESH_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const SEEN_RETRY_INTERVAL_MS = 60 * 1000;

const recordedSeen = new Map();
const pendingSeen = new Map();
const inFlightSeen = new Map();
let seenWritePromise;
let seenRefreshTimer;

function seenEntries(place, alerts) {
  return alerts.flatMap((alert) =>
    alert.ids.map((id) => [place.id, id, severityRank(alert.severity)]),
  );
}

function seenCacheKey(placeId, alertId) {
  return JSON.stringify([placeId, alertId]);
}

function scheduleSeenRefresh(delay) {
  clearTimeout(seenRefreshTimer);
  if (recordedSeen.size === 0 && pendingSeen.size === 0) return;

  const nextRefresh = Math.min(
    ...[...recordedSeen.values()].map(
      ({ writtenAt }) => writtenAt + SEEN_REFRESH_INTERVAL_MS,
    ),
  );
  const wait = delay ?? Math.max(0, nextRefresh - Date.now());
  seenRefreshTimer = setTimeout(() => {
    seenRefreshTimer = undefined;
    const now = Date.now();
    for (const [key, seen] of recordedSeen) {
      if (now - seen.writtenAt >= SEEN_REFRESH_INTERVAL_MS) {
        const pending = pendingSeen.get(key);
        pendingSeen.set(key, [
          seen.placeId,
          seen.alertId,
          Math.min(seen.rank, pending?.[2] ?? seen.rank),
        ]);
      }
    }
    flushSeenWrites().catch(() => {});
  }, wait);
}

function flushSeenWrites() {
  if (seenWritePromise) return seenWritePromise;

  seenWritePromise = (async () => {
    while (pendingSeen.size > 0) {
      const batch = [...pendingSeen.values()];
      pendingSeen.clear();
      for (const [placeId, alertId, rank] of batch) {
        inFlightSeen.set(seenCacheKey(placeId, alertId), [
          placeId,
          alertId,
          rank,
        ]);
      }
      try {
        await markSeen(batch);
      } catch (error) {
        for (const [placeId, alertId, rank] of batch) {
          const key = seenCacheKey(placeId, alertId);
          inFlightSeen.delete(key);
          const pending = pendingSeen.get(key);
          pendingSeen.set(
            key,
            [placeId, alertId, Math.min(rank, pending?.[2] ?? rank)],
          );
        }
        throw error;
      }

      const writtenAt = Date.now();
      for (const [placeId, alertId, rank] of batch) {
        const key = seenCacheKey(placeId, alertId);
        const previous = recordedSeen.get(key);
        inFlightSeen.delete(key);
        recordedSeen.set(key, {
          placeId,
          alertId,
          rank: Math.min(rank, previous?.rank ?? rank),
          writtenAt,
        });
      }
    }
  })().finally(() => {
    seenWritePromise = undefined;
    scheduleSeenRefresh(
      pendingSeen.size > 0 ? SEEN_RETRY_INTERVAL_MS : undefined,
    );
  });
  return seenWritePromise;
}

function rememberSeen(entries) {
  const now = Date.now();
  for (const [placeId, alertId, rank] of entries) {
    const key = seenCacheKey(placeId, alertId);
    const recorded = recordedSeen.get(key);
    const pending = pendingSeen.get(key);
    const inFlight = inFlightSeen.get(key);
    if (
      !pending &&
      recorded?.rank <= rank &&
      now - recorded.writtenAt < SEEN_REFRESH_INTERVAL_MS
    ) {
      continue;
    }
    if (!pending && inFlight?.[2] <= rank) continue;
    pendingSeen.set(
      key,
      [placeId, alertId, Math.min(rank, pending?.[2] ?? rank)],
    );
  }
  return pendingSeen.size > 0
    ? flushSeenWrites()
    : seenWritePromise ?? Promise.resolve();
}

/** Active Extreme and Severe alerts that pass the settings of a place. */
function urgentAlerts(alerts, place) {
  return applyThresholds(alerts, place.watch).shown.filter(
    (alert) =>
      !isWorldwideAlert(alert) &&
      isActive(alert) &&
      severityRank(alert.severity) <= LOWEST_NOTIFIED_RANK,
  );
}

/** Keeps alerts the reader has seen on the page from being notified later. */
export function markAlertsSeen(place, alerts) {
  const urgent = urgentAlerts(alerts, place);
  return urgent.length > 0
    ? rememberSeen(seenEntries(place, urgent))
    : Promise.resolve();
}

async function checkPlace(place, seenRank, registration) {
  const { alerts } = await fetchAlerts(place);
  const urgent = urgentAlerts(alerts, place);
  // An alert that got worse since it was seen is worth a new notification.
  const fresh = urgent.filter((alert) =>
    alert.ids.every((id) => seenRank(place.id, id) > severityRank(alert.severity)),
  );

  for (const alert of fresh) {
    try {
      // The page may have marked this alert seen while the feeds were loading.
      let latestSeenRank = seenRank;
      try {
        latestSeenRank = await loadSeen();
      } catch {
        // Fall back to the initial snapshot if the latest state is unavailable.
      }
      if (
        !alert.ids.every(
          (id) =>
            latestSeenRank(place.id, id) > severityRank(alert.severity),
        )
      ) {
        continue;
      }
      const current = (await loadPlaces()).find(({ id }) => id === place.id);
      if (
        !current ||
        current.lat !== place.lat ||
        current.lon !== place.lon ||
        JSON.stringify(current.watch) !== JSON.stringify(place.watch)
      ) {
        return;
      }
      await registration.showNotification(
        `${alert.severity}: ${alert.event} — ${current.name}`,
        {
          body: [
            alert.headline,
            Date.parse(alert.messageExpires) <= Date.now() &&
              "This message has expired and may be out of date.",
            `Source: ${alert.source}`,
          ]
            .filter(Boolean)
            .join("\n"),
          // One per alert: a shared tag would let a later, milder alert replace
          // an extreme one that nobody has read yet.
          tag: `5-mins-${place.id}-${alert.id}`,
          renotify: true,
          requireInteraction: place.watch?.critical === true,
          icon: new URL("../icons/icon-192.png", import.meta.url).href,
          timestamp: Date.parse(alert.effective) || Date.now(),
        },
      );
      await markSeen(seenEntries(place, [alert]));
    } catch {
      // A failed alert must not prevent other alerts from being delivered.
    }
  }
  // Keep refreshing previously seen alerts, but retry failed notifications.
  const alreadySeen = urgent.filter((alert) => !fresh.includes(alert));
  if (alreadySeen.length > 0) {
    await markSeen(seenEntries(place, alreadySeen));
  }
}

/** Checks every watched place and notifies about new urgent alerts. */
export async function checkPlaces(registration) {
  const [places, seenRank] = await Promise.all([loadPlaces(), loadSeen()]);
  await Promise.allSettled(
    places.map((place) => checkPlace(place, seenRank, registration)),
  );
}
