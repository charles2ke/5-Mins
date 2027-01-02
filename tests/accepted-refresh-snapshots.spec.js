import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  gdacsEvent,
  miami,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

for (const legacy of [false, true]) {
test(`a delayed refresh respects cancellation (${legacy ? "legacy cache; persistence fails" : "per-feed cache"})`, async ({
  page, context,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  const delayedWarning = weatherAlert("delayed", {
    headline: "Canceled delayed warning",
    effective: new Date(now - 60 * 60 * 1000).toISOString(),
    expires: new Date(now + 6 * 60 * 60 * 1000).toISOString(),
  });
  await stub(page, { weather: [delayedWarning] });

  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  let markGdacsStarted;
  const gdacsStarted = new Promise((resolve) => { markGdacsStarted = resolve; });
  await page.route("https://www.gdacs.org/**", async (route) => {
    markGdacsStarted();
    await delayed;
    await route.fulfill({ json: { features: [] } });
  });
  const nwsResponsePromise = page.waitForResponse((response) =>
    response.url().startsWith("https://api.weather.gov/") &&
    response.url().includes("/alerts?") &&
    response.ok(),
  );
  await seed(page, [{
    ...miami,
    alertIds: ["urn:oid:delayed"],
    people: [{
      ...miami.people[0],
      safeAt: new Date(now - 30 * 60 * 1000).toISOString(),
    }],
  }]);
  await page.goto("/");
  const nwsResponse = await nwsResponsePromise;
  await nwsResponse.finished();
  await gdacsStarted;
  const cancellationTime = await page.evaluate(() => Date.now() + 1000);

  const other = await context.newPage();
  await other.goto("/setup.html");
  const cancellation = await other.evaluate(async ({ time, legacy }) => {
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))
      .find(({ id }) => id === "miami");
    const sources = [
      "US National Weather Service",
      "USGS Earthquake Hazards Program",
      "GDACS global disaster alerts",
      "NASA EONET natural events",
      "NOAA Space Weather Prediction Center",
    ];
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const { reconcileCheckInAlerts } = await import("/assets/js/store.js");
    if (legacy) {
      localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
        [location.id]: {
          alerts: [], asOf: time, coverageAsOf: time, missing: [],
          lat: location.lat, lon: location.lon, radiusKm: null,
        },
      }));
    } else {
      await saveAlerts(location, {
        alerts: [],
        asOf: time,
        feedCoverage: Object.fromEntries(sources.map((source) => [source, time])),
      }, [location]);
    }
    const saved = await reconcileCheckInAlerts(location.id, {
      groups: [],
      asOf: time,
      partial: false,
      alertIdsAtStart: location.alertIds,
      feedVersions: Object.fromEntries(sources.map((source) => [
        source, { time },
      ])),
    });
    return {
      alertIds: saved.alertIds,
      safeAt: saved.people[0].safeAt,
    };
  }, { time: cancellationTime, legacy });
  expect(cancellation.alertIds ?? []).toEqual([]);
  expect(cancellation.safeAt).toBe(new Date(now - 30 * 60 * 1000).toISOString());

  if (legacy) {
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "5-mins.alerts.v1") throw new Error("Cache storage unavailable");
        return setItem.call(this, key, value);
      };
    });
  }
  release();
  await expect(page.locator("#refresh-status")).toContainText("Updated");
  await expect(activeAlerts(page)).toHaveCount(0);
  const saved = await page.evaluate(() => ({
    cache: JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami.alerts,
    location: JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
  }));
  expect(saved.cache).toEqual([]);
  expect(saved.location.alertIds ?? []).not.toContain("urn:oid:delayed");
  expect(saved.location.people[0].safeAt).toBe(
    new Date(now - 30 * 60 * 1000).toISOString(),
  );
  await other.close();
});
}

test("partial refresh shows fresh feeds but retains failed-feed alerts only in cache", async ({
  page,
}) => {
  const cachedAt = Date.now() - 60 * 60 * 1000;
  const cachedWarning = {
    id: "urn:oid:retained",
    ids: ["urn:oid:retained"],
    source: "US National Weather Service",
    sources: [{ name: "US National Weather Service" }],
    severity: "Extreme",
    hazard: "storm",
    headline: "Retained old warning",
    effective: new Date(cachedAt).toISOString(),
    expires: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
  };
  await page.addInitScript(({ location, cachedAt, cachedWarning }) => {
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([location]));
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [cachedWarning],
        asOf: cachedAt,
        coverageAsOf: cachedAt,
        feedCoverage: { "US National Weather Service": cachedAt },
        missing: [],
        lat: location.lat,
        lon: location.lon,
        radiusKm: null,
      },
    }));
  }, { location: miami, cachedAt, cachedWarning });
  await stub(page, { gdacs: [gdacsEvent("EQ", "fresh-earthquake")] });
  await page.route("https://api.weather.gov/**", (route) => route.abort());
  await page.goto("/");

  await expect(page.locator("#refresh-status")).toContainText("Updated");
  await expect(activeAlerts(page)).toContainText("GDACS event fresh-earthquake");
  await expect(activeAlerts(page)).not.toContainText("Retained old warning");
  const cachedAlerts = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami.alerts,
  );
  expect(cachedAlerts.map(({ headline }) => headline)).toContain(
    "Retained old warning",
  );
});
