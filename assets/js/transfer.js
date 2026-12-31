/**
 * Moves locations and people to another browser: as a JSON file, or packed
 * into the fragment of a link (and its QR code), which browsers never send to
 * a server.
 */
import { qrcode } from "./vendor/qrcode-generator.js?v=20261231";
import { normaliseLocation } from "./store.js?v=20261231";

const APP = "5-mins";
const VERSION = 1;
const HASH_PREFIX = "#import=";
/** Longer links make a QR code too dense for a phone camera. */
const MAX_QR_LENGTH = 1200;
export const MAX_IMPORT_BYTES = 1024 * 1024;
const ALERT_WATCH_STATE_KEYS = [
  "alertIds",
  "alertValidity",
  "alertsAsOf",
  "alertWatchChange",
  "alertFeedVersions",
  "alertIdVersions",
];

function createAlertWatchChangeToken() {
  return globalThis.crypto?.randomUUID?.() ??
    `watch-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createLocationId() {
  return globalThis.crypto?.randomUUID?.() ??
    `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function changesAlertWatch(existing, incoming) {
  return existing.minSeverity !== incoming.minSeverity ||
    JSON.stringify([...existing.hazards].sort()) !==
      JSON.stringify([...incoming.hazards].sort());
}

/** The export, without device-local check-ins or alert reconciliation state. */
export function exportData(locations) {
  return {
    app: APP,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    locations: locations.map(({ people, ...location }) => {
      for (const key of ALERT_WATCH_STATE_KEYS) {
        delete location[key];
      }
      return {
        ...location,
        people: people.map(({ safeAt, ...person }) => person),
      };
    }),
  };
}

function withTextId(entry) {
  return { ...entry, id: typeof entry?.id === "string" ? entry.id : undefined };
}

/** Reads an export. Throws a message for the reader when it is unusable. */
export function parseImport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not a 5-Mins export: it could not be read.");
  }
  if (data?.app !== APP || !Array.isArray(data.locations)) {
    throw new Error("This is not a 5-Mins export.");
  }
  if (data.version !== VERSION) {
    throw new Error("This export was made by a different version of 5-Mins.");
  }
  const locations = [];
  let skipped = 0;
  for (const entry of data.locations) {
    try {
      if (![entry?.lat, entry?.lon].every((value) =>
        (typeof value === "number" ||
          (typeof value === "string" && value.trim() !== "")) &&
        Number.isFinite(Number(value)),
      )) throw new Error("Missing or invalid coordinates.");
      const people = Array.isArray(entry.people) ? entry.people : [];
      const location = normaliseLocation({
        ...withTextId(entry),
        people: people.map((person) => ({ ...withTextId(person), safeAt: null })),
        ...Object.fromEntries(
          ALERT_WATCH_STATE_KEYS.map((key) => [key, undefined]),
        ),
      });
      skipped += people.length - location.people.length;
      locations.push(location);
    } catch {
      skipped += 1;
    }
  }
  if (locations.length === 0) {
    throw new Error("This export contains no usable locations.");
  }
  return { locations, skipped };
}

function samePlace(a, b) {
  return (
    a.id === b.id || (a.name === b.name && a.lat === b.lat && a.lon === b.lon)
  );
}

/**
 * Adds `incoming` to `current`. A location that already exists is replaced,
 * but keeps the check-ins and seen alerts of this device.
 */
export function mergeImport(current, incoming) {
  const merged = [...current];
  let replaced = 0;
  for (const location of incoming) {
    const index = merged.findIndex((candidate) => samePlace(candidate, location));
    if (index === -1) {
      merged.push(location);
      continue;
    }
    const existing = merged[index];
    replaced += 1;
    const moved =
      existing.lat !== location.lat || existing.lon !== location.lon;
    const alertWatchChange = moved
      ? undefined
      : changesAlertWatch(existing.watch, location.watch)
        ? createAlertWatchChangeToken()
        : existing.alertWatchChange;
    merged[index] = {
      ...location,
      id: moved ? createLocationId() : existing.id,
      ...(moved
        ? {}
        : {
            alertIds: existing.alertIds,
            alertValidity: existing.alertValidity,
            alertsAsOf: existing.alertsAsOf,
            alertWatchChange,
            alertFeedVersions: existing.alertFeedVersions,
            alertIdVersions: existing.alertIdVersions,
          }),
      people: location.people.map((person) => ({
        ...person,
        safeAt: moved
          ? null
          : existing.people.find((candidate) => candidate.id === person.id)
              ?.safeAt ?? null,
      })),
    };
  }
  return { locations: merged, replaced };
}

export function importLink(data, base) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const packed = btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  const url = new URL("setup.html", base);
  url.search = "";
  url.hash = `${HASH_PREFIX}${packed}`;
  return url.href;
}

/** The export text in a link's fragment, or null when it carries none. */
export function readImportHash(hash) {
  if (!hash.startsWith(HASH_PREFIX)) return null;
  try {
    const packed = hash.slice(HASH_PREFIX.length);
    const binary = atob(packed.replaceAll("-", "+").replaceAll("_", "/"));
    return new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
  } catch {
    // Not base64: parseImport explains that the text is unusable.
    return "";
  }
}

/** Draws `text` as a QR code, or returns null when it is too long to scan. */
export function drawQrCode(text) {
  if (text.length > MAX_QR_LENGTH) return null;
  const code = qrcode(0, "L");
  code.addData(text);
  code.make();

  const count = code.getModuleCount();
  let path = "";
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (code.isDark(row, column)) path += `M${column} ${row}h1v1h-1z`;
    }
  }

  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  // Scanners need four light modules around the code.
  svg.setAttribute("viewBox", `-4 -4 ${count + 8} ${count + 8}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "QR code with your locations and people");
  svg.setAttribute("shape-rendering", "crispEdges");
  const background = document.createElementNS(namespace, "path");
  background.setAttribute("d", `M-4 -4h${count + 8}v${count + 8}h-${count + 8}z`);
  background.setAttribute("fill", "#fff");
  const modules = document.createElementNS(namespace, "path");
  modules.setAttribute("d", path);
  modules.setAttribute("fill", "#000");
  svg.append(background, modules);
  return svg;
}
