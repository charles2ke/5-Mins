import {
  activeUntil,
  applyThresholds,
  fetchAlerts,
  isActive,
  isWorldwideAlert,
  severityRank,
} from "./alerts.js?v=20261231";
import { loadPlaces, loadSeen, markSeen } from "./watch-db.js?v=20261231";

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
  return alerts.flatMap((alert) => {
    const updatedAt = Date.parse(alert.updated);
    const expiresAt = activeUntil(alert);
    const hasPeriodData =
      Number.isFinite(expiresAt) ||
      Number.isFinite(updatedAt) ||
      alert.ongoing === true;
    return alert.ids.map((id) => {
      const entry = [place.id, id, severityRank(alert.severity)];
      if (hasPeriodData) entry.push(expiresAt);
      if (Number.isFinite(updatedAt)) entry.push(updatedAt);
      return entry;
    });
  });
}

function seenCacheKey(placeId, alertId) {
  return JSON.stringify([placeId, alertId]);
}

function seenEntry(placeId, alertId, rank, activeUntil, updatedAt) {
  const entry = [placeId, alertId, rank];
  if (activeUntil !== undefined || updatedAt !== undefined) {
    entry.push(activeUntil);
  }
  if (updatedAt !== undefined) entry.push(updatedAt);
  return entry;
}

function startsNewPeriod(activeUntil, updatedAt, now = Date.now()) {
  return (
    Number.isFinite(activeUntil) &&
    activeUntil <= now &&
    (updatedAt === undefined || updatedAt >= activeUntil)
  );
}

function isStalePriorPeriod(previous, incoming, now = Date.now()) {
  const activeUntil = incoming[3];
  return (
    Number.isFinite(activeUntil) &&
    activeUntil <= now &&
    (previous?.[3] === Number.POSITIVE_INFINITY ||
      (Number.isFinite(previous?.[3]) &&
        previous[3] > now &&
        activeUntil < previous[3]))
  );
}

function mergeSeenEntry(previous, incoming) {
  if (isStalePriorPeriod(previous, incoming)) return previous;
  const incomingHasPeriodData = incoming.length > 3;
  const newPeriod =
    incomingHasPeriodData &&
    startsNewPeriod(previous[3], incoming[4]);
  const newerSnapshot =
    newPeriod ||
    (incomingHasPeriodData &&
      (incoming[4] === undefined
        ? previous[4] === undefined
        : previous[4] === undefined || incoming[4] >= previous[4]));
  return seenEntry(
    incoming[0],
    incoming[1],
    newPeriod ? incoming[2] : Math.min(previous[2], incoming[2]),
    newerSnapshot ? incoming[3] : previous[3],
    newerSnapshot && incoming[4] !== undefined
      ? incoming[4]
      : previous[4],
  );
}

function hasNewSnapshot(previous, incoming) {
  if (incoming.length <= 3) return false;
  if (startsNewPeriod(previous?.[3], incoming[4])) return true;
  if (incoming[4] === undefined) {
    return previous?.[4] === undefined && incoming[3] !== previous?.[3];
  }
  return (
    previous?.[4] === undefined ||
    incoming[4] > previous[4] ||
    (incoming[4] === previous[4] && incoming[3] !== previous[3])
  );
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
        const entry = seenEntry(
          seen.placeId,
          seen.alertId,
          Math.min(seen.rank, pending?.[2] ?? seen.rank),
          seen.activeUntil,
          seen.updatedAt,
        );
        pendingSeen.set(key, pending ? mergeSeenEntry(pending, entry) : entry);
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
      for (const entry of batch) {
        inFlightSeen.set(seenCacheKey(entry[0], entry[1]), entry);
      }
      try {
        await markSeen(batch);
      } catch (error) {
        for (const entry of batch) {
          const [placeId, alertId] = entry;
          const key = seenCacheKey(placeId, alertId);
          inFlightSeen.delete(key);
          const pending = pendingSeen.get(key);
          pendingSeen.set(key, pending ? mergeSeenEntry(pending, entry) : entry);
        }
        throw error;
      }

      const writtenAt = Date.now();
      for (const entry of batch) {
        const [placeId, alertId] = entry;
        const key = seenCacheKey(placeId, alertId);
        const previous = recordedSeen.get(key);
        inFlightSeen.delete(key);
        const merged = previous
          ? mergeSeenEntry(
              seenEntry(
                placeId,
                alertId,
                previous.rank,
                previous.activeUntil,
                previous.updatedAt,
              ),
              entry,
            )
          : entry;
        recordedSeen.set(key, {
          placeId,
          alertId,
          rank: merged[2],
          activeUntil: merged[3],
          updatedAt: merged[4],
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
  for (const entry of entries) {
    const [placeId, alertId, rank] = entry;
    const key = seenCacheKey(placeId, alertId);
    const recorded = recordedSeen.get(key);
    const pending = pendingSeen.get(key);
    const inFlight = inFlightSeen.get(key);
    const recordedEntry =
      recorded &&
      seenEntry(
        placeId,
        alertId,
        recorded.rank,
        recorded.activeUntil,
        recorded.updatedAt,
      );
    if (
      [recordedEntry, pending, inFlight].some((previous) =>
        isStalePriorPeriod(previous, entry, now),
      )
    ) {
      continue;
    }
    if (
      !pending &&
      recorded?.rank <= rank &&
      !hasNewSnapshot(
        recordedEntry,
        entry,
      ) &&
      now - recorded.writtenAt < SEEN_REFRESH_INTERVAL_MS
    ) {
      continue;
    }
    if (
      !pending &&
      inFlight?.[2] <= rank &&
      !hasNewSnapshot(inFlight, entry)
    ) {
      continue;
    }
    pendingSeen.set(key, pending ? mergeSeenEntry(pending, entry) : entry);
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
  // Escalations and alerts that become active again after their seen end time
  // are worth a new notification.
  const fresh = urgent.filter((alert) =>
    alert.ids.every((id) =>
      seenRank(place.id, id, alert.updated) > severityRank(alert.severity),
    ),
  );
  // Persist active extensions before any notification can delay this check.
  const alreadySeen = urgent.filter((alert) => !fresh.includes(alert));
  if (alreadySeen.length > 0) {
    try {
      await markSeen(seenEntries(place, alreadySeen));
    } catch {
      // Persistence failures must not block unrelated fresh alerts.
    }
  }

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
            latestSeenRank(place.id, id, alert.updated) >
            severityRank(alert.severity),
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
}

/** Checks every watched place and notifies about new urgent alerts. */
export async function checkPlaces(registration) {
  const [places, seenRank] = await Promise.all([loadPlaces(), loadSeen()]);
  await Promise.allSettled(
    places.map((place) => checkPlace(place, seenRank, registration)),
  );
}
