import { activeUntil, distanceKm, severityRank, timeValue } from "./alerts.js";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/**
 * How close two reports of the same hazard, from different feeds, must be to
 * count as one event. Deliberately strict: showing an event twice is better
 * than hiding a second one. Hazards that are not listed are never merged on
 * time and place alone.
 *
 * An earthquake is an instant, so the origin times are compared. The other
 * hazards last for days, so their periods must overlap within `slackMs`.
 */
const RULES = {
  earthquake: { km: 100, slackMs: 5 * MINUTE },
  storm: { km: 300, slackMs: DAY },
  flood: { km: 50, slackMs: DAY },
  volcano: { km: 20, slackMs: DAY },
  wildfire: { km: 10, slackMs: DAY },
  landslide: { km: 10, slackMs: DAY },
};

/** Milliseconds between two reports; zero when their periods overlap. */
function timeGap(a, b) {
  const [startA, startB] = [timeValue(a.effective), timeValue(b.effective)];
  if (a.hazard === "earthquake") return Math.abs(startA - startB);
  const end = (alert, start) => {
    const expires = timeValue(alert.expires);
    return Math.max(
      start,
      Number.isFinite(expires) ? expires : timeValue(alert.updated),
    );
  };
  const endA = end(a, startA);
  const endB = end(b, startB);
  return Math.max(0, startB - endA, startA - endB);
}

/** How well two alerts match, lower is better, or null for separate events. */
function matchScore(a, b) {
  if (a.source === b.source) return null;
  if (a.sameAs === b.id || b.sameAs === a.id) return [-1, 0];
  const rule = RULES[a.hazard];
  if (!rule || a.hazard !== b.hazard || !a.position || !b.position) return null;
  if (!a.effective || !b.effective) return null;

  const gap = timeGap(a, b);
  const endsBefore = (alert, other) =>
    Number.isFinite(timeValue(alert.expires)) &&
    timeValue(alert.expires) < timeValue(other.effective);
  if (
    gap > rule.slackMs ||
    (a.hazard !== "earthquake" && (endsBefore(a, b) || endsBefore(b, a)))
  ) return null;
  const km = distanceKm(
    a.position.lat,
    a.position.lon,
    b.position.lat,
    b.position.lon,
  );
  return km <= rule.km ? [gap, km] : null;
}

/**
 * False for a report that is merely still open while another feed says the
 * event is over: EONET can leave an event open long after its last sighting.
 * Only a recent sighting from after that end keeps the event active.
 */
function outlivesEnd(alert, group, now) {
  if (activeUntil(alert) !== Number.POSITIVE_INFINITY) return true;
  const ends = relevantEnds(alert, group, now)
    .map((other) => timeValue(other.expires ?? other.updated ?? other.effective));
  const updated = timeValue(alert.updated);
  const seen =
    updated === Number.NEGATIVE_INFINITY
      ? timeValue(alert.effective)
      : updated;
  return ends.every((end) => seen > end && seen > now - DAY);
}

function endedReports(group, now) {
  return group
    .filter((other) => activeUntil(other) <= now)
    .filter((other) => other.ongoing === false || other.expires);
}

function relevantEnds(alert, group, now) {
  const ends = endedReports(group, now);
  // An explicitly current GDACS report is not closed by another feed.
  return alert.source === "GDACS global disaster alerts" && alert.ongoing === true
    ? ends.filter((other) => other.source === alert.source)
    : ends;
}

function combine(group, now = Date.now()) {
  const [first] = group;
  const worst = group.reduce((found, alert) =>
    severityRank(alert.severity) < severityRank(found.severity) ? alert : found,
  );
  // An old open report cannot overrule an end unless its last sighting is recent.
  const until = (alert) =>
    relevantEnds(alert, group, now).length > 0 &&
    activeUntil(alert) === Number.POSITIVE_INFINITY
      ? timeValue(alert.updated ?? alert.effective) + DAY
      : activeUntil(alert);
  const latest = group
    .filter((alert) => outlivesEnd(alert, group, now))
    .reduce((found, alert) =>
      until(alert) > until(found) ? alert : found,
    );
  const cappedOpen =
    activeUntil(latest) === Number.POSITIVE_INFINITY &&
    relevantEnds(latest, group, now).length > 0;
  const { sameAs, ...merged } = first;
  return {
    ...merged,
    components: group.flatMap((alert) => alert.components ?? [alert]),
    ids: [...new Set(group.flatMap((alert) => alert.ids ?? [alert.id]))],
    source: group.map((alert) => alert.source).join(" + "),
    sources: group.map((alert) => ({ name: alert.source, url: alert.url })),
    severity: worst.severity,
    effective:
      group.map((alert) => alert.effective).filter(Boolean).sort()[0] ?? null,
    updated: latest.updated ?? latest.effective ?? null,
    expires: latest.expires ?? null,
    ongoing: cappedOpen ? null : latest.ongoing ?? null,
  };
}

/** Re-evaluates the lifecycle of a merged alert using its saved reports. */
export function refreshMergedAlert(alert, now = Date.now()) {
  return Array.isArray(alert.components) && alert.components.length > 0
    ? combine(alert.components, now)
    : alert;
}

/** The next time a component can change the merged alert's lifecycle. */
export function nextAlertTransition(alert, now = Date.now()) {
  const components = alert.components ?? [alert];
  const candidates = [activeUntil(alert)];
  for (const component of components) {
    candidates.push(activeUntil(component));
    if (activeUntil(component) === Number.POSITIVE_INFINITY) {
      candidates.push(timeValue(component.updated ?? component.effective) + DAY);
    }
  }
  return Math.min(...candidates.filter((time) => time > now));
}

/**
 * Merges reports of the same event from different feeds into one alert that
 * credits every source.
 *
 * The best matches are joined first and a feed contributes at most one report
 * to an event, so an aftershock is never folded into the main shock.
 */
export function mergeAlerts(alerts) {
  const pairs = [];
  alerts.forEach((a, i) => {
    for (let j = i + 1; j < alerts.length; j += 1) {
      const score = matchScore(a, alerts[j]);
      if (score) pairs.push({ i, j, score });
    }
  });
  pairs.sort((a, b) => a.score[0] - b.score[0] || a.score[1] - b.score[1]);

  const groups = alerts.map((alert) => [alert]);
  for (const { i, j } of pairs) {
    const [into, from] = [groups[i], groups[j]];
    if (into === from) continue;
    const sources = new Set(into.map((alert) => alert.source));
    if (from.some((alert) => sources.has(alert.source))) continue;
    if (into.some((a) => from.some((b) => !matchScore(a, b)))) continue;
    // Kept in feed order, so the most specific feed names the event.
    const joined = [...into, ...from].sort(
      (a, b) => alerts.indexOf(a) - alerts.indexOf(b),
    );
    for (const alert of joined) groups[alerts.indexOf(alert)] = joined;
  }
  return [...new Set(groups)].map((group) => combine(group));
}
