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

function seenEntries(place, alerts) {
  return alerts.flatMap((alert) =>
    alert.ids.map((id) => [place.id, id, severityRank(alert.severity)]),
  );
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
    ? markSeen(seenEntries(place, urgent))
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
      await registration.showNotification(
        `${alert.severity}: ${alert.event} — ${place.name}`,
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
