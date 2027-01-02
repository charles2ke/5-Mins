/**
 * Turns the background check on and off, and says plainly when this browser
 * cannot do it. Used by the switch on the install page and by the status line
 * on the home page.
 */
import { CHECK_TAG } from "./background.js?v=20261231";
import { loadLocationsStrict, STORAGE_KEY } from "./store.js?v=20261231";
import { savePlaces } from "./watch-db.js?v=20261231";

/** How often to ask for a check; the browser decides, usually far less often. */
const MIN_INTERVAL_MS = 60 * 60 * 1000;

const MESSAGES = {
  unsupported:
    "Background alerts are not supported in this browser. Load Home or manually refresh it to discover new alerts.",
  blocked:
    "Notifications are blocked for 5-Mins, so nothing warns you while it is closed. Allow them in the browser or system settings, then come back here.",
  "needs-install":
    "Not on yet: this browser only checks in the background for installed apps that are used regularly. Install 5-Mins, open it from your apps and turn this on again.",
  "storage-error":
    "Could not update the watch list for background alerts. Existing background-alert settings are unchanged and may still use an older saved list. Check site storage and try again.",
  "storage-error-on":
    "Could not update the watch list for background alerts. Background alerts remain on and may use an older saved list. Check site storage and try again.",
  off: "Off. Load Home or manually refresh it to discover new alerts.",
  on: "On. The browser checks from time to time, sometimes only once or twice a day, so an alert can arrive hours late or not at all.",
};

export function backgroundMessage(state) {
  return MESSAGES[state];
}

export function supportsBackgroundAlerts() {
  return (
    "serviceWorker" in navigator &&
    "Notification" in globalThis &&
    "PeriodicSyncManager" in globalThis &&
    "indexedDB" in globalThis
  );
}

function locationsForBackground() {
  const raw = globalThis.localStorage.getItem(STORAGE_KEY);
  if (raw === null) {
    throw new Error("The saved watch list is missing.");
  }
  const locations = loadLocationsStrict({ getItem: () => raw });
  if (locations === null) {
    throw new Error("The saved watch list is invalid.");
  }
  return locations;
}

async function backgroundPermission() {
  try {
    const status = await navigator.permissions.query({
      name: "periodic-background-sync",
    });
    return status.state;
  } catch {
    return "denied";
  }
}

async function backgroundStorageError() {
  return (await backgroundState().catch(() => null)) === "on"
    ? "storage-error-on"
    : "storage-error";
}

/** "unsupported", "blocked", "needs-install", "off" or "on". */
export async function backgroundState() {
  if (!supportsBackgroundAlerts()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const registration = await navigator.serviceWorker.getRegistration();
  const tags = (await registration?.periodicSync?.getTags()) ?? [];
  if (Notification.permission !== "granted" || !tags.includes(CHECK_TAG)) {
    return "off";
  }
  return (await backgroundPermission()) === "granted" ? "on" : "needs-install";
}

export async function enableBackgroundAlerts() {
  if (!supportsBackgroundAlerts()) return "unsupported";
  try {
    locationsForBackground();
  } catch {
    return backgroundStorageError();
  }
  const permission = await Notification.requestPermission();
  if (permission === "denied") return "blocked";
  if (permission !== "granted") return "off";
  try {
    await savePlaces();
  } catch {
    return backgroundStorageError();
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    await registration.periodicSync.register(CHECK_TAG, {
      minInterval: MIN_INTERVAL_MS,
    });
  } catch {
    return "needs-install";
  }
  return backgroundState();
}

export async function disableBackgroundAlerts() {
  const registration = await navigator.serviceWorker.getRegistration();
  await registration?.periodicSync?.unregister(CHECK_TAG);
  return backgroundState();
}

const toggle = document.querySelector("#background-toggle");
const status = document.querySelector("#background-status");

function show(state) {
  if (status) {
    status.dataset.state = state;
    status.textContent = `Alerts while 5-Mins is closed: ${MESSAGES[state]}`;
  }
  if (toggle) {
    toggle.hidden = state === "unsupported";
    toggle.setAttribute(
      "aria-checked",
      String(state === "on" || state === "storage-error-on"),
    );
  }
}

toggle?.addEventListener("click", async () => {
  const turnOff = toggle.getAttribute("aria-checked") === "true";
  toggle.disabled = true;
  try {
    show(await (turnOff ? disableBackgroundAlerts() : enableBackgroundAlerts()));
  } catch {
    show("off");
  } finally {
    toggle.disabled = false;
  }
});

if (status) {
  backgroundState().then(show, () => show("off"));
}
