import {
  hazardFromEonet,
  hazardFromGdacs,
  hazardFromName,
} from "./hazards.js?v=20261231";
import { mergeAlerts } from "./merge.js?v=20261231";
import { nextCoverageOrder } from "./watch-db.js?v=20261231";

const NWS_ENDPOINT = "https://api.weather.gov/alerts";
const USGS_ENDPOINT = "https://earthquake.usgs.gov/fdsnws/event/1/query";
const GDACS_ENDPOINT =
  "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH";
const EONET_ENDPOINT = "https://eonet.gsfc.nasa.gov/api/v3/events";
const SWPC_ENDPOINT = "https://services.swpc.noaa.gov/products/alerts.json";
const NOAA_SOURCE_NAME = "NOAA Space Weather Prediction Center";
let noaaFetchCompletionOrder = 0;

const SEVERITY_ORDER = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"];

/** `area` used by alerts that affect the whole planet. */
const WORLDWIDE_AREA = "Worldwide";
const WORLDWIDE_AREA_KEY = WORLDWIDE_AREA.toLowerCase();

/** Alerts are shown for the week leading up to now. */
const ALERT_WINDOW_DAYS = 7;
/** Earthquakes below this magnitude are not treated as a disaster alert. */
const MIN_MAGNITUDE = 4.5;
/** How far around the location earthquakes are considered relevant. */
const EARTHQUAKE_RADIUS_KM = 300;
/**
 * How far around the location the worldwide multi-hazard feeds are considered
 * relevant. These feeds report large scale events (cyclones, floods, wildfires)
 * with a single centre point, so the radius is wider than for earthquakes.
 */
const GLOBAL_EVENT_RADIUS_KM = 1000;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
/**
 * Several feeds publish no end time (an earthquake has none). Their alerts
 * count as active for this long after the last report.
 */
const NO_EXPIRY_ACTIVE_MS = MS_PER_DAY;
const EARTH_RADIUS_KM = 6371;

const GDACS_EVENT_TYPES = {
  DR: "Drought",
  EQ: "Earthquake",
  FL: "Flood",
  TC: "Tropical cyclone",
  TS: "Tsunami",
  VO: "Volcanic activity",
  WF: "Wildfire",
};

function windowStart(now) {
  return new Date(now.getTime() - ALERT_WINDOW_DAYS * MS_PER_DAY);
}

export function severityRank(severity) {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

function magnitudeSeverity(magnitude) {
  if (!Number.isFinite(magnitude)) return "Unknown";
  if (magnitude >= 7) return "Extreme";
  if (magnitude >= 6) return "Severe";
  if (magnitude >= 5) return "Moderate";
  return "Minor";
}

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

/** Great-circle distance, in kilometres, between two coordinates. */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(deltaLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Returns the first `[lon, lat]` pair of a GeoJSON coordinate array, whatever
 * its nesting depth, so points, lines and polygons can all be located.
 */
function firstCoordinate(coordinates) {
  if (!Array.isArray(coordinates)) return null;
  const [first, second] = coordinates;
  if (typeof first === "number" && typeof second === "number") {
    return Number.isFinite(first) && Number.isFinite(second)
      ? [first, second]
      : null;
  }
  for (const entry of coordinates) {
    const found = firstCoordinate(entry);
    if (found) return found;
  }
  return null;
}

/**
 * Normalises a feed timestamp to an ISO string. GDACS and the space weather
 * feed publish UTC timestamps without a timezone designator, which browsers
 * would otherwise read as local time.
 */
function toIsoDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let candidate = value;
  if (typeof candidate !== "number") {
    candidate = String(candidate).trim();
    if (!candidate) return null;
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(candidate)) {
      candidate = `${candidate.replace(" ", "T")}Z`;
    }
  }
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Comparable timestamp for a feed date; unusable dates sort oldest. */
export function timeValue(value) {
  const iso = toIsoDate(value);
  return iso ? Date.parse(iso) : Number.NEGATIVE_INFINITY;
}

/** The position of a GeoJSON coordinate array, or null when it has none. */
function toPosition(coordinates) {
  const point = firstCoordinate(coordinates);
  return point ? { lat: point[1], lon: point[0] } : null;
}

function isNearby(lat, lon, position, radiusKm) {
  if (!position) return false;
  return distanceKm(lat, lon, position.lat, position.lon) <= radiusKm;
}

function httpUrl(value, fallback) {
  return typeof value === "string" && /^https?:\/\//.test(value)
    ? value
    : fallback;
}

async function fetchJson(url, fetchImpl) {
  const timeoutMs = 5000;
  const retries = 1;
  let attempt = 0;

  while (true) {
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timer =
      controller == null
        ? null
        : setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(url, {
        headers: { Accept: "application/geo+json, application/json" },
        signal: controller?.signal,
      });
      if (!response.ok) {
        const error = new Error(`Request failed with status ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } catch (error) {
      const timedOut = controller?.signal.aborted === true;
      if (timedOut) {
        error = new Error(`Request timed out after ${timeoutMs / 1000} seconds`);
      }
      const retryable =
        timedOut ||
        error.name === "TypeError" ||
        error.status === 408 ||
        error.status === 429 ||
        (error.status >= 500 && error.status <= 599);
      if (attempt >= retries || !retryable) {
        throw error;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }
}

/**
 * The National Weather Service rejects coordinates with more than four decimal
 * places (about ten metres of precision) with a 400 response.
 */
function nwsPoint(value) {
  return String(Number(Number(value).toFixed(4)));
}

/**
 * The National Weather Service also rejects timestamps that carry
 * milliseconds, which `Date.prototype.toISOString` always adds, so the
 * fractional seconds are dropped before the UTC designator.
 */
function nwsTime(date) {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/**
 * Latitude and longitude boxes the National Weather Service issues alerts for.
 * The feed answers 400 for a point it cannot resolve to a US forecast zone, so
 * locations abroad (Dublin, Tokyo, ...) skip it rather than report an error.
 */
const NWS_COVERAGE = [
  // Mainland United States and surrounding marine zones.
  { minLat: 23, maxLat: 50, minLon: -127, maxLon: -64 },
  // Alaska and nearby marine zones.
  { minLat: 50, maxLat: 72, minLon: -170, maxLon: -129 },
  // The western Aleutians, across the antimeridian.
  { minLat: 47, maxLat: 56, minLon: 170, maxLon: 180 },
  // Hawaii.
  { minLat: 15, maxLat: 24, minLon: -163, maxLon: -152 },
  // Puerto Rico and the US Virgin Islands.
  { minLat: 17, maxLat: 19, minLon: -68, maxLon: -64 },
  // Guam and the Northern Mariana Islands.
  { minLat: 12, maxLat: 21, minLon: 143, maxLon: 147 },
  // American Samoa.
  { minLat: -16, maxLat: -12, minLon: -172, maxLon: -168 },
];

function coveredByNws(lat, lon) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  return NWS_COVERAGE.some(
    (box) =>
      latitude >= box.minLat &&
      latitude <= box.maxLat &&
      longitude >= box.minLon &&
      longitude <= box.maxLon,
  );
}

function nwsUrl(lat, lon, now) {
  const params = new URLSearchParams({
    point: `${nwsPoint(lat)},${nwsPoint(lon)}`,
    start: nwsTime(windowStart(now)),
    end: nwsTime(now),
    status: "actual",
    // Updates extend a warning and cancellations end it early, so both are
    // needed to tell what is still in force.
    message_type: "alert,update,cancel",
    limit: "500",
  });
  return `${NWS_ENDPOINT}?${params.toString()}`;
}

function usgsUrl(lat, lon, now, radiusKm) {
  const params = new URLSearchParams({
    format: "geojson",
    latitude: String(lat),
    longitude: String(lon),
    maxradiuskm: String(radiusKm ?? EARTHQUAKE_RADIUS_KM),
    minmagnitude: String(MIN_MAGNITUDE),
    starttime: windowStart(now).toISOString(),
    orderby: "time",
  });
  return `${USGS_ENDPOINT}?${params.toString()}`;
}

function gdacsUrl(now) {
  const params = new URLSearchParams({
    fromdate: windowStart(now).toISOString().slice(0, 10),
    todate: now.toISOString().slice(0, 10),
  });
  return `${GDACS_ENDPOINT}?${params.toString()}`;
}

function eonetUrl() {
  const params = new URLSearchParams({
    status: "all",
    days: String(ALERT_WINDOW_DAYS),
  });
  return `${EONET_ENDPOINT}?${params.toString()}`;
}

/** The bare identifier of an alert, whether it is given as a URN or a URL. */
function nwsId(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    if (url.origin === "https://api.weather.gov") {
      const prefix = "/alerts/";
      if (url.pathname.startsWith(prefix)) {
        return decodeURIComponent(url.pathname.slice(prefix.length));
      }
    }
  } catch {
    // URNs and bare identifiers need no URL parsing.
  }
  return text.startsWith(`${NWS_ENDPOINT}/`)
    ? text.slice(`${NWS_ENDPOINT}/`.length)
    : text;
}

function nwsReferences(props) {
  const references = Array.isArray(props?.references) ? props.references : [];
  return references
    .map((reference) => nwsId(reference?.identifier || reference?.["@id"]))
    .filter(Boolean);
}

function mapWeatherAlerts(payload) {
  const features = Array.isArray(payload?.features) ? payload.features : [];
  const referencesById = new Map();
  for (const [index, feature] of features.entries()) {
    const props = feature?.properties ?? {};
    const id = nwsId(props.id || feature?.id || `nws-${index}`);
    if (id) referencesById.set(id, nwsReferences(props));
  }
  const cyclicIds = new Set();
  for (const start of referencesById.keys()) {
    const seen = new Set();
    const pending = [...(referencesById.get(start) ?? [])];
    let reachesStart = false;
    while (pending.length) {
      const current = pending.pop();
      if (current === start) {
        reachesStart = true;
        break;
      }
      if (seen.has(current)) continue;
      seen.add(current);
      pending.push(...(referencesById.get(current) ?? []));
    }
    if (reachesStart) cyclicIds.add(start);
  }
  const referenceClosure = (id) => {
    if (!id || cyclicIds.has(id)) return [];
    const found = new Set();
    const pending = [id];
    while (pending.length) {
      const current = pending.shift();
      if (found.has(current)) continue;
      found.add(current);
      for (const reference of referencesById.get(current) ?? []) {
        if (!cyclicIds.has(reference) && !found.has(reference)) pending.push(reference);
      }
    }
    found.delete(id);
    return [...found];
  };
  // An update or cancellation replaces all messages in its explicit reference
  // chain, not only the immediately named message.
  const superseded = new Set(
    features.flatMap((feature, index) =>
      referenceClosure(nwsId(feature?.properties?.id || feature?.id || `nws-${index}`))
    ),
  );
  return features.flatMap((feature, index) => {
    const props = feature?.properties ?? {};
    const id = props.id || feature?.id || `nws-${index}`;
    if (superseded.has(nwsId(id))) return [];
    const cancelled = String(props.messageType).toLowerCase() === "cancel";
    const bareId = nwsId(id);
    const referencedIds = referenceClosure(bareId);
    return [
      {
        id,
        // Earlier messages of the same warning, so an update is not mistaken
        // for a new alert.
        ids: [...new Set([id, bareId, ...referencedIds])],
        source: "US National Weather Service",
        event: props.event || "Weather alert",
        hazard: hazardFromName(props.event),
        severity: SEVERITY_ORDER.includes(props.severity)
          ? props.severity
          : "Unknown",
        headline: props.headline || props.description || "",
        area: props.areaDesc || "",
        effective: toIsoDate(props.effective || props.onset),
        updated: toIsoDate(props.sent),
        // `ends` is when the hazard ends; `expires` is only when the message
        // is due to be replaced.
        expires: toIsoDate(
          cancelled ? props.sent : props.ends || props.expires,
        ),
        messageExpires: toIsoDate(props.expires),
        ongoing: cancelled ? false : null,
        url: httpUrl(props.id, "https://www.weather.gov/"),
      },
    ];
  });
}

function mapEarthquakeAlerts(payload) {
  const features = Array.isArray(payload?.features) ? payload.features : [];
  return features.map((feature, index) => {
    const props = feature?.properties ?? {};
    const magnitude = Number(props.mag);
    return {
      id: feature?.id || `usgs-${index}`,
      source: "USGS Earthquake Hazards Program",
      event: Number.isFinite(magnitude)
        ? `Magnitude ${magnitude.toFixed(1)} earthquake`
        : "Earthquake",
      hazard: "earthquake",
      severity: magnitudeSeverity(magnitude),
      headline: props.title || props.place || "",
      area: props.place || "",
      effective: toIsoDate(props.time),
      updated: toIsoDate(props.updated),
      expires: null,
      position: toPosition(feature?.geometry?.coordinates),
      url: httpUrl(props.url, "https://earthquake.usgs.gov/earthquakes/map/"),
    };
  });
}

function gdacsSeverity(alertLevel) {
  switch (String(alertLevel ?? "").toLowerCase()) {
    case "red":
      return "Extreme";
    case "orange":
      return "Severe";
    case "green":
      return "Minor";
    default:
      return "Unknown";
  }
}

/** GDACS reports the event links either as a string or as a set of links. */
function gdacsReportUrl(props) {
  const links = props?.url;
  if (typeof links === "string") {
    return httpUrl(links, "https://www.gdacs.org/");
  }
  return httpUrl(
    links?.report,
    httpUrl(links?.details, "https://www.gdacs.org/"),
  );
}

/**
 * What GDACS says about the end of an event. `todate` is the last day the
 * event was reported, not an expiry, so a report explicitly marked current
 * stays open regardless of that date.
 */
function gdacsEnd(props, now) {
  const until = toIsoDate(props.todate);
  // An earthquake is over in seconds, whatever its report status.
  if (props.eventtype === "EQ") return { expires: null, ongoing: null };
  const current = String(props.iscurrent ?? "").toLowerCase();
  if (current === "false") return { expires: until, ongoing: false };
  if (current === "true") return { expires: null, ongoing: true };
  if (until && Date.parse(until) > now.getTime()) {
    return { expires: until, ongoing: null };
  }
  return { expires: null, ongoing: null };
}

function mapGdacsAlerts(payload, { lat, lon, now, radiusKm }) {
  const features = Array.isArray(payload?.features) ? payload.features : [];
  return features.flatMap((feature, index) => {
    const position = toPosition(feature?.geometry?.coordinates);
    if (!isNearby(lat, lon, position, radiusKm ?? GLOBAL_EVENT_RADIUS_KM)) {
      return [];
    }
    const props = feature?.properties ?? {};
    return [
      {
        id: props.eventid
          ? `gdacs-${props.eventtype ?? "XX"}-${props.eventid}`
          : `gdacs-${index}`,
        source: "GDACS global disaster alerts",
        event: GDACS_EVENT_TYPES[props.eventtype] || "Disaster",
        hazard: hazardFromGdacs(props.eventtype),
        severity: gdacsSeverity(props.alertlevel),
        headline:
          props.name || props.description || props.severitydata?.severitytext ||
          "",
        area: props.country || "",
        effective: toIsoDate(props.fromdate),
        updated:
          props.eventtype === "EQ" ? null : toIsoDate(props.todate),
        ...gdacsEnd(props, now),
        position,
        url: gdacsReportUrl(props),
      },
    ];
  });
}

/**
 * The GDACS id of an EONET event that names a GDACS report as its source,
 * e.g. `https://www.gdacs.org/report.aspx?eventtype=VO&eventid=1000134`.
 */
function gdacsReference(sources) {
  for (const source of sources) {
    if (source?.id !== "GDACS") continue;
    try {
      const params = new URL(source.url).searchParams;
      const type = params.get("eventtype");
      const id = params.get("eventid");
      if (type && id) return `gdacs-${type}-${id}`;
    } catch {
      // Not a usable link: fall back to matching on time and place.
    }
  }
  return null;
}

function mapNaturalEvents(payload, { lat, lon, radiusKm }) {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  return events.flatMap((event, index) => {
    const geometries = Array.isArray(event?.geometry) ? event.geometry : [];
    // Events are tracked over time, so use the most recently dated position.
    const latest = geometries.reduce((found, geometry) => {
      if (!firstCoordinate(geometry?.coordinates)) return found;
      if (!found) return geometry;
      return timeValue(geometry.date) > timeValue(found.date)
        ? geometry
        : found;
    }, null);
    const position = toPosition(latest?.coordinates);
    if (!isNearby(lat, lon, position, radiusKm ?? GLOBAL_EVENT_RADIUS_KM)) {
      return [];
    }
    const dates = geometries
      .map((geometry) => toIsoDate(geometry?.date))
      .filter(Boolean)
      .sort();
    const category = Array.isArray(event?.categories) ? event.categories[0] : null;
    const hazard = hazardFromEonet(category);
    const reporters = Array.isArray(event?.sources) ? event.sources : [];
    return [
      {
        id: event?.id ? `eonet-${event.id}` : `eonet-${index}`,
        // EONET tracks confirmed natural events but publishes no severity.
        severity: "Unknown",
        source: "NASA EONET natural events",
        event: category?.title || "Natural event",
        hazard,
        headline: event?.title || "",
        area: event?.description || "",
        effective: dates[0] ?? null,
        updated: toIsoDate(latest.date),
        expires: toIsoDate(event?.closed),
        ongoing: event?.closed ? false : hazard === "earthquake" ? null : true,
        position,
        sameAs: gdacsReference(reporters),
        url: httpUrl(reporters[0]?.url, "https://eonet.gsfc.nasa.gov/"),
      },
    ];
  });
}

/** Reads the NOAA space weather scale (G, R or S, 1 to 5) out of a message. */
function spaceWeatherSeverity(message) {
  let worst = 0;
  for (const match of String(message ?? "").matchAll(/\b[GRS]([1-5])\b/g)) {
    worst = Math.max(worst, Number(match[1]));
  }
  if (worst >= 4) return "Extreme";
  if (worst === 3) return "Severe";
  if (worst === 2) return "Moderate";
  if (worst === 1) return "Minor";
  return "Unknown";
}

function spaceWeatherMessage(message) {
  const match = String(message ?? "").match(
    /^\s*(ALERT|WARNING|WATCH|SUMMARY|(?:EXTENDED|CANCEL) (?:ALERT|WARNING|WATCH))\s*:\s*(.+)$/m,
  );
  return match ? { kind: match[1].toLowerCase(), text: match[2].trim() } : null;
}

/**
 * The end of the last day a watch predicts a storm for. Watches are issued
 * days ahead and list the days without a year, e.g. "May 11:  G4 (Severe)".
 */
function spaceWeatherWatchEnd(message, issued) {
  const issuedAt = Date.parse(issued);
  const year = new Date(issuedAt).getUTCFullYear();
  let end = Number.NEGATIVE_INFINITY;
  for (const [, month, day] of String(message ?? "").matchAll(
    /\b([A-Z][a-z]{2}) (\d{1,2}):\s*G[1-5]\b/g,
  )) {
    let start = Date.parse(`${day} ${month} ${year} 00:00:00 GMT`);
    // A watch issued in December can be about January.
    if (start < issuedAt - 30 * MS_PER_DAY) {
      start = Date.parse(`${day} ${month} ${year + 1} 00:00:00 GMT`);
    }
    if (Number.isFinite(start)) end = Math.max(end, start + MS_PER_DAY);
  }
  return Number.isFinite(end) ? new Date(end).toISOString() : null;
}

/** Product and serial number of a message, or of the one it refers to. */
function spaceWeatherSerial(message, label) {
  const text = String(message ?? "");
  const code = text.match(/^\s*Space Weather Message Code:\s*(\w+)/m)?.[1];
  const serial = text.match(
    new RegExp(`^\\s*${label}\\s*:\\s*(\\d+)`, "m"),
  )?.[1];
  return code && serial ? `${code}-${serial}` : null;
}

/** Leaves out messages that a later one cancelled, extended or superseded. */
function currentSpaceWeather(entries) {
  const issuedAt = (entry) => timeValue(toIsoDate(entry.issue_datetime));
  let watchesSince = Number.NEGATIVE_INFINITY;
  const newestBySerial = new Map();
  const referencedAt = new Map();
  for (const entry of entries) {
    const serial = spaceWeatherSerial(entry.message, "Serial Number");
    if (serial) {
      const newest = newestBySerial.get(serial);
      if (!newest || issuedAt(entry) >= issuedAt(newest)) {
        newestBySerial.set(serial, entry);
      }
    }
    for (const label of ["Cancel Serial Number", "Extension to Serial Number"]) {
      const target = spaceWeatherSerial(entry.message, label);
      if (target) {
        referencedAt.set(
          target,
          Math.max(referencedAt.get(target) ?? Number.NEGATIVE_INFINITY, issuedAt(entry)),
        );
      }
    }
  }
  const isWatch = (entry) => spaceWeatherMessage(entry.message)?.kind === "watch";
  for (const entry of entries) {
    if (isWatch(entry) && /supersedes any\/all prior watches/i.test(entry.message)) {
      watchesSince = Math.max(watchesSince, issuedAt(entry));
    }
  }
  return entries.filter((entry) => {
    const serial = spaceWeatherSerial(entry.message, "Serial Number");
    if (serial && newestBySerial.get(serial) !== entry) return false;
    if (serial && referencedAt.get(serial) > issuedAt(entry)) return false;
    return !isWatch(entry) || issuedAt(entry) >= watchesSince;
  });
}

/** The end of validity a warning states, e.g. "Valid To: 2026 Jan 05 1200 UTC". */
function spaceWeatherExpiry(message) {
  const match = String(message ?? "").match(
    /(?:Now Valid Until|Valid To)\s*:\s*(\d{4}) ([A-Z][a-z]{2}) (\d{1,2}) (\d{2})(\d{2}) UTC/,
  );
  if (!match) return null;
  const [, year, month, day, hours, minutes] = match;
  return toIsoDate(`${day} ${month} ${year} ${hours}:${minutes}:00 GMT`);
}

function mapSpaceWeatherAlerts(payload, { now }) {
  const entries = Array.isArray(payload) ? payload.filter(Boolean) : [];
  const cutoff = windowStart(now).getTime();
  return currentSpaceWeather(entries).flatMap((entry, index) => {
    const issued = toIsoDate(entry?.issue_datetime);
    if (!issued || Date.parse(issued) < cutoff) return [];
    const message = spaceWeatherMessage(entry?.message);
    // Summaries describe events that are already over.
    if (!message || message.kind === "summary") return [];
    return [
      {
        id: entry?.product_id
          ? `swpc-${entry.product_id}-${issued}`
          : `swpc-${index}`,
        source: "NOAA Space Weather Prediction Center",
        event: `Space weather ${message.kind}`,
        severity: spaceWeatherSeverity(entry?.message),
        headline: message.text,
        area: WORLDWIDE_AREA,
        hazard: "other",
        effective: issued,
        expires:
          message.kind === "watch"
            ? spaceWeatherWatchEnd(entry.message, issued)
            : spaceWeatherExpiry(entry.message),
        ongoing: message.kind.startsWith("cancel") ? false : null,
        url: "https://www.swpc.noaa.gov/noaa-scales-explanation",
      },
    ];
  });
}

/**
 * Fetches every disaster alert available for a location during the past
 * {@link ALERT_WINDOW_DAYS} days.
 *
 * Sources are queried independently so that one failing feed still lets the
 * other alerts through; failures are reported in the `errors` array, `missing`
 * names the feeds that failed, and `failed` is true when not one answered.
 *
 * `watch.radiusKm` replaces the default radius of the feeds that report a
 * position. The other settings of a location are applied afterwards with
 * {@link applyThresholds}.
 */
export async function fetchAlerts(
  { lat, lon, watch },
  { fetchImpl = globalThis.fetch.bind(globalThis), now = new Date() } = {},
) {
  const radiusKm = watch?.radiusKm ?? null;
  const context = { lat, lon, now, radiusKm };
  const sources = [
    // Only asked for US locations: the feed answers 400 elsewhere.
    ...(coveredByNws(lat, lon)
      ? [
          {
            name: "US National Weather Service",
            url: nwsUrl(lat, lon, now),
            map: mapWeatherAlerts,
          },
        ]
      : []),
    {
      name: "USGS Earthquake Hazards Program",
      url: usgsUrl(lat, lon, now, radiusKm),
      map: mapEarthquakeAlerts,
    },
    {
      name: "GDACS global disaster alerts",
      url: gdacsUrl(now),
      map: mapGdacsAlerts,
    },
    {
      name: "NASA EONET natural events",
      url: eonetUrl(),
      map: mapNaturalEvents,
    },
    {
      name: NOAA_SOURCE_NAME,
      url: SWPC_ENDPOINT,
      map: mapSpaceWeatherAlerts,
    },
  ];

  const results = await Promise.all(
    sources.map(async (source) => {
      try {
        const payload = await fetchJson(source.url, fetchImpl);
        // Capture wall time before waiting for the cross-context counter.
        const coverageAsOf = Date.now();
        const order = nextCoverageOrder().catch(() => undefined);
        const noaaCompletionOrder =
          source.name === NOAA_SOURCE_NAME ? ++noaaFetchCompletionOrder : null;
        const alerts = source.map(payload, context);
        const coverageOrder = await order;
        return {
          alerts,
          error: null,
          // Wall clock: a monotonic timer can fall behind while asleep.
          coverageAsOf,
          coverageOrder,
          noaaCompletionOrder,
        };
      } catch (error) {
        return {
          alerts: [],
          error: `${source.name}: ${error.message || "request failed"}`,
          noaaCompletionOrder: null,
        };
      }
    }),
  );

  // Only the first alert seen for an id is kept.
  const seen = new Set();
  const unique = [];
  for (const result of results) {
    for (const alert of result.alerts) {
      if (seen.has(alert.id)) continue;
      seen.add(alert.id);
      unique.push(alert);
    }
  }

  // Feeds overlap: an earthquake can be reported by USGS, GDACS and EONET.
  const alerts = mergeAlerts(unique);

  const errors = results
    .map((result) => result.error)
    .filter((error) => error !== null);

  alerts.sort((a, b) => {
    const bySeverity = severityRank(a.severity) - severityRank(b.severity);
    if (bySeverity !== 0) return bySeverity;
    return String(b.effective ?? "").localeCompare(String(a.effective ?? ""));
  });

  const missing = sources
    .filter((source, index) => results[index].error !== null)
    .map((source) => source.name);
  const noaaCompletionOrder =
    results.find((result) => result.noaaCompletionOrder !== null)
      ?.noaaCompletionOrder ?? null;
  const feedCoverage = Object.fromEntries(
    sources.flatMap((source, index) =>
      results[index].error === null
        ? [[source.name, results[index].coverageAsOf]]
        : [],
    ),
  );
  const feedOrder = Object.fromEntries(
    sources.flatMap((source, index) =>
      results[index].error === null && Number.isSafeInteger(results[index].coverageOrder)
        ? [[source.name, results[index].coverageOrder]]
        : [],
    ),
  );
  return {
    alerts,
    errors,
    missing,
    failed: missing.length === sources.length,
    noaaCompletionOrder,
    feedCoverage,
    feedOrder,
  };
}

/**
 * When an alert stops being active, in milliseconds: `Infinity` while its
 * source still reports it as open, `-Infinity` once the source ended it.
 */
export function activeUntil(alert) {
  if (alert.ongoing === false) return Number.NEGATIVE_INFINITY;
  if (alert.expires) return timeValue(alert.expires);
  if (alert.ongoing === true) return Number.POSITIVE_INFINITY;
  const reported = timeValue(alert.updated ?? alert.effective);
  // Without any date there is no ground to call it over.
  return reported === Number.NEGATIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : reported + NO_EXPIRY_ACTIVE_MS;
}

export function isActive(alert, now = Date.now()) {
  return activeUntil(alert) > now;
}

/**
 * Applies the minimum severity and hazard types a location is limited to.
 * Returns the alerts that pass and how many were left out, so the page can
 * say that something is hidden.
 */
export function applyThresholds(alerts, watch) {
  const minimum = watch?.minSeverity
    ? severityRank(watch.minSeverity)
    : Number.POSITIVE_INFINITY;
  const hazards = watch?.hazards ?? [];
  const shown = alerts.filter(
    (alert) =>
      severityRank(alert.severity) <= minimum &&
      (hazards.length === 0 || hazards.includes(alert.hazard ?? "other")),
  );
  return { shown, hidden: alerts.length - shown.length };
}

/**
 * True for alerts that affect the whole planet rather than one place, such as
 * the NOAA space weather alerts. They are listed once, under "Worldwide",
 * instead of being repeated on every location.
 */
export function isWorldwideAlert(alert) {
  return String(alert?.area ?? "").trim().toLowerCase() === WORLDWIDE_AREA_KEY;
}

export { ALERT_WINDOW_DAYS, SEVERITY_ORDER, WORLDWIDE_AREA, magnitudeSeverity };
