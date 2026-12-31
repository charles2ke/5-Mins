import { expect, test } from "@playwright/test";

test("event matching includes source end times but keeps earthquakes instantaneous", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const report = (source, hazard, effective, expires) => ({
      id: source,
      source,
      hazard,
      severity: "Unknown",
      effective,
      updated: effective,
      expires,
      position: { lat: 25, lon: -80 },
    });
    const eonet = report("EONET", "wildfire", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z");
    const gdacs = report("GDACS", "wildfire", "2026-01-03T00:00:00Z", null);
    const late = report("GDACS", "wildfire", "2026-01-07T00:00:00Z", null);
    const nextFire = {
      ...report("GDACS", "wildfire", "2026-01-05T23:00:00Z", null),
      position: { lat: 25.045, lon: -80 },
    };
    const updatedAfterEnd = { ...eonet, updated: "2026-01-10T00:00:00Z" };
    const quake = report("EONET", "earthquake", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z");
    const otherQuake = report("GDACS", "earthquake", "2026-01-03T00:00:00Z", null);
    return {
      overlap: mergeAlerts([eonet, gdacs]).length,
      separated: mergeAlerts([eonet, late]).length,
      ended: mergeAlerts([updatedAfterEnd, late]).length,
      quakes: mergeAlerts([quake, otherQuake]).length,
      shortGap: mergeAlerts([eonet, nextFire]).length,
      referenced: mergeAlerts([eonet, { ...nextFire, sameAs: eonet.id }]).length,
    };
  });
  expect(result).toEqual({
    overlap: 1, separated: 2, ended: 2, quakes: 2, shortGap: 2, referenced: 1,
  });
});
