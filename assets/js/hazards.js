/**
 * The hazard types a location can be limited to, and how each feed's own
 * vocabulary maps onto them.
 */
export const HAZARDS = [
  { key: "earthquake", label: "Earthquake" },
  { key: "tsunami", label: "Tsunami" },
  { key: "storm", label: "Storm and wind" },
  { key: "flood", label: "Flood" },
  { key: "wildfire", label: "Wildfire" },
  { key: "volcano", label: "Volcano" },
  { key: "winter", label: "Snow, ice and cold" },
  { key: "heat", label: "Extreme heat" },
  { key: "drought", label: "Drought" },
  { key: "landslide", label: "Landslide" },
  { key: "other", label: "Other" },
];

const HAZARD_KEYS = new Set(HAZARDS.map((hazard) => hazard.key));

export function isHazard(key) {
  return HAZARD_KEYS.has(key);
}

export function hazardLabel(key) {
  return HAZARDS.find((hazard) => hazard.key === key)?.label ?? "Other";
}

/**
 * National Weather Service event names, most specific first: a "Winter Storm
 * Warning" is winter weather and a "Coastal Flood Watch" is a flood, although
 * both would also match the broader storm wording.
 */
const NAME_PATTERNS = [
  ["tsunami", /tsunami/i],
  ["earthquake", /earthquake/i],
  ["volcano", /volcan|ashfall/i],
  ["landslide", /landslide|debris flow|mudslide/i],
  ["wildfire", /\bfires?\b|wildfire|red flag/i],
  ["winter", /winter|snow|blizzard|\bice\b|\bicing\b|freez|frost|\bcold\b|wind chill|sleet|avalanche/i],
  ["flood", /flood|hydrologic|storm surge/i],
  ["heat", /\bheat\b/i],
  ["drought", /drought/i],
  ["storm", /storm|hurricane|typhoon|cyclone|tornado|\bwinds?\b|\bgale\b|squall/i],
];

export function hazardFromName(name) {
  const text = String(name ?? "");
  return NAME_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

const GDACS_HAZARDS = {
  DR: "drought",
  EQ: "earthquake",
  FL: "flood",
  TC: "storm",
  TS: "tsunami",
  VO: "volcano",
  WF: "wildfire",
};

export function hazardFromGdacs(eventType) {
  return GDACS_HAZARDS[eventType] ?? "other";
}

const EONET_HAZARDS = {
  drought: "drought",
  earthquakes: "earthquake",
  floods: "flood",
  landslides: "landslide",
  severeStorms: "storm",
  snow: "winter",
  volcanoes: "volcano",
  wildfires: "wildfire",
};

export function hazardFromEonet(category) {
  // "tempExtremes" covers both heat and cold, so it stays under "other".
  return EONET_HAZARDS[category?.id] ?? "other";
}
