import { expect, test } from "@playwright/test";
import { miami, seed, stub, weatherAlert } from "./alerting-helpers.js";

for (const setting of ["hazard", "severity"]) {
test(`offline ${setting} change reconciles older cached warnings once`, async ({ page }) => {
  const cacheTime = "2026-12-29T12:00:00.000Z";
  const feedTime = Date.parse("2026-12-29T17:00:00.000Z");
  const place = {
    ...miami,
    watch: setting === "hazard"
      ? { hazards: ["flood"] }
      : { minSeverity: "Extreme" },
    alertIds: ["newer"],
    alertValidity: { newer: null },
    alertsAsOf: feedTime,
    people: [{ ...miami.people[0], safeAt: cacheTime }],
  };
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [place]);
  await page.addInitScript(({ location, asOf }) => {
    if (localStorage.getItem("5-mins.alerts.v1")) return;
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [{
          id: "storm", ids: ["storm"], source: "US National Weather Service",
          event: "Hurricane Warning", headline: "Storm warning", severity: "Severe",
          hazard: "storm", effective: asOf, expires: "2026-12-30T10:00:00.000Z",
        }],
        asOf, missing: [], lat: location.lat, lon: location.lon, radiusKm: null,
      },
    }));
  }, { location: place, asOf: cacheTime });
  for (const url of [
    "https://api.weather.gov/**", "https://earthquake.usgs.gov/**",
    "https://www.gdacs.org/**", "https://eonet.gsfc.nasa.gov/**",
    "https://services.swpc.noaa.gov/**", "https://api.open-meteo.com/**",
  ]) await page.route(url, (route) => route.fulfill({ status: 503 }));

  await page.goto("/setup.html");
  await page.getByText("Alert settings:").click();
  if (setting === "hazard") {
    await page.getByRole("checkbox", { name: "Storm and wind" }).check();
  } else {
    await page.getByLabel("Minimum severity").selectOption("Severe");
  }
  await page.getByRole("button", { name: "Save alert settings" }).click();
  await expect(page.locator("[data-watch-status]")).toHaveText("Saved.");
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toContainText("Storm warning");
  await expect(page.getByRole("button", { name: "I'm safe: Ada Lovelace" })).toBeVisible();
  const age = await page.locator("[data-stale]:visible").first().textContent();
  expect(age).toContain("may be stale");
  const read = () => page.evaluate(() => ({
    location: JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
    cache: JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami,
  }));
  const saved = await read();
  expect(saved.location.people[0].safeAt).toBeNull();
  expect(saved.location.alertIds).toEqual(expect.arrayContaining(["newer", "storm"]));
  expect(saved.location.alertValidity.newer).toBeNull();
  expect(saved.location.alertsAsOf).toBe(feedTime);
  expect(saved.location.alertWatchChange).toBeUndefined();
  expect(saved.cache.asOf).toBe(cacheTime);
  await page.getByRole("button", { name: "I'm safe: Ada Lovelace" }).click();
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.getByRole("button", { name: "Refresh alerts" })).toBeEnabled();
  await expect.poll(async () => (await read()).location.people[0].safeAt).not.toBeNull();
  await expect(page.locator("[data-stale]:visible").first()).toHaveText(age);
});
}

for (const setting of ["hazard", "severity"]) {
test(`offline imported ${setting} broadening reconciles cached warnings`, async ({ page }) => {
  const cacheTime = "2026-12-29T12:00:00.000Z";
  const feedTime = Date.parse("2026-12-29T17:00:00.000Z");
  const watch = setting === "hazard"
    ? {
        radiusKm: null,
        minSeverity: "Severe",
        hazards: ["flood"],
        critical: false,
      }
    : {
        radiusKm: null,
        minSeverity: "Extreme",
        hazards: ["storm"],
        critical: false,
      };
  const place = {
    ...miami,
    watch,
    alertIds: ["current"],
    alertValidity: { current: null },
    alertsAsOf: feedTime,
    people: [{ ...miami.people[0], safeAt: cacheTime }],
  };
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [place]);
  await page.addInitScript(({ location, asOf }) => {
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [{
          id: "storm",
          ids: ["storm"],
          source: "US National Weather Service",
          event: "Hurricane Warning",
          headline: "Cached storm warning",
          severity: "Severe",
          hazard: "storm",
          effective: asOf,
          expires: "2026-12-30T10:00:00.000Z",
        }],
        asOf,
        missing: [],
        lat: location.lat,
        lon: location.lon,
        radiusKm: null,
      },
    }));
  }, { location: place, asOf: cacheTime });
  await page.route("https://**/*", (route) => route.abort());
  await page.goto("/setup.html");
  await page.locator("#import-input").setInputFiles({
    name: "broader-watch.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      app: "5-mins",
      version: 1,
      locations: [{
        ...miami,
        watch: {
          radiusKm: null,
          minSeverity: "Severe",
          hazards: setting === "hazard" ? ["flood", "storm"] : ["storm"],
          critical: false,
        },
      }],
    })),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const imported = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
  );
  expect(imported.alertWatchChange).toEqual(expect.any(String));
  expect(imported.alertIds).toEqual(["current"]);
  expect(imported.people[0].safeAt).toBe(cacheTime);

  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toContainText(
    "Cached storm warning",
  );
  await expect(page.getByRole("button", { name: "I'm safe: Ada Lovelace" })).toBeVisible();
  const saved = await page.evaluate(() => ({
    location: JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
    cache: JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami,
  }));
  expect(saved.location.alertIds.sort()).toEqual(["current", "storm"]);
  expect(saved.location.alertValidity.current).toBeNull();
  expect(saved.location.alertsAsOf).toBe(feedTime);
  expect(saved.location.people[0].safeAt).toBeNull();
  expect(saved.location.alertWatchChange).toBeUndefined();
  expect(saved.cache.asOf).toBe(cacheTime);
  await expect(page.locator("[data-stale]:visible").first()).toContainText("may be stale");
});
}

test("unchanged import preserves state against an equal-time stale feed version", async ({ page }) => {
  const asOf = Date.now();
  const safeAt = "2026-12-29T12:00:00.000Z";
  const place = {
    ...miami,
    watch: {
      radiusKm: null,
      minSeverity: "Severe",
      hazards: ["storm", "flood"],
      critical: false,
    },
    alertIds: ["current"],
    alertValidity: { current: asOf + 60_000 },
    alertsAsOf: asOf,
    alertFeedVersions: { A: { time: asOf, order: 2 } },
    alertIdVersions: { current: { A: { time: asOf, order: 2 } } },
    people: [{ ...miami.people[0], safeAt }],
  };
  await seed(page, [place]);
  await page.goto("/setup.html");
  await page.locator("#import-input").setInputFiles({
    name: "unchanged-watch.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      app: "5-mins",
      version: 1,
      locations: [{ ...miami, watch: place.watch }],
    })),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const result = await page.evaluate(async ({ id, asOf }) => {
    const { loadLocations, reconcileCheckInAlerts } = await import("/assets/js/store.js");
    const before = loadLocations()[0];
    const stale = await reconcileCheckInAlerts(id, {
      groups: [{ ids: ["current"], sources: ["A"], until: asOf + 1 }],
      partial: false,
      asOf,
      alertIdsAtStart: ["current"],
      feedVersions: { A: { time: asOf, order: 1 } },
    });
    return { before, stale };
  }, { id: place.id, asOf });

  expect(result.before.alertIds).toEqual(["current"]);
  expect(result.before.alertFeedVersions).toEqual({ A: { time: asOf, order: 2 } });
  expect(result.before.alertIdVersions).toEqual({
    current: { A: { time: asOf, order: 2 } },
  });
  expect(result.before.alertValidity.current).toBe(asOf + 60_000);
  expect(result.before.people[0].safeAt).toBe(safeAt);
  expect(result.stale.alertIds).toEqual(["current"]);
  expect(result.stale.alertFeedVersions).toEqual({ A: { time: asOf, order: 2 } });
  expect(result.stale.alertIdVersions).toEqual({
    current: { A: { time: asOf, order: 2 } },
  });
  expect(result.stale.alertValidity.current).toBe(asOf + 60_000);
  expect(result.stale.people[0].safeAt).toBe(safeAt);
});

test("offline cached alerts reset check-ins without refreshing the cache age", async ({ page }) => {
  const place = {
    ...miami,
    watch: { hazards: ["storm"] },
    alertIds: ["flood"],
    people: [{ ...miami.people[0], safeAt: "2026-12-29T12:00:00.000Z" }],
  };
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [place]);
  await page.addInitScript((location) => {
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [{
          id: "storm", ids: ["storm"], source: "US National Weather Service",
          event: "Hurricane Warning", headline: "Storm warning", severity: "Severe",
          hazard: "storm", effective: "2026-12-29T10:00:00.000Z",
          expires: "2026-12-30T10:00:00.000Z",
        }],
        asOf: "2026-12-29T12:00:00.000Z",
        missing: [],
        lat: location.lat,
        lon: location.lon,
        radiusKm: null,
      },
    }));
  }, place);
  for (const url of [
    "https://api.weather.gov/**",
    "https://earthquake.usgs.gov/**",
    "https://www.gdacs.org/**",
    "https://eonet.gsfc.nasa.gov/**",
    "https://services.swpc.noaa.gov/**",
    "https://api.open-meteo.com/**",
  ]) {
    await page.route(url, (route) => route.fulfill({ status: 503 }));
  }
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toContainText("Storm warning");
  await expect(page.getByRole("button", { name: "I'm safe: Ada Lovelace" })).toBeVisible();
  const stored = await page.evaluate(() => ({
    location: JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
    cache: JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami,
  }));
  expect(stored.location.people[0].safeAt).toBeNull();
  expect(stored.location.alertIds).toEqual(expect.arrayContaining(["flood", "storm"]));
  expect(stored.cache.asOf).toBe("2026-12-29T12:00:00.000Z");
});

test("offline worldwide alerts use the newest NOAA coverage even when empty", async ({ page }) => {
  const second = { ...miami, id: "second", name: "Second" };
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [miami, second]);
  await page.addInitScript(([first, other]) => {
    const source = "NOAA Space Weather Prediction Center";
    const entry = (location, asOf, alerts) => ({
      alerts, asOf, coverageAsOf: asOf, feedCoverage: { [source]: asOf },
      missing: [], lat: location.lat, lon: location.lon, radiusKm: null,
    });
    const old = "2026-12-29T12:00:00.000Z";
    const recent = "2026-12-29T17:00:00.000Z";
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [first.id]: entry(first, old, [{
        id: "old-noaa", ids: ["old-noaa"], source, area: "Worldwide",
        event: "Space weather warning", headline: "Old warning", severity: "Severe",
        effective: old, expires: "2026-12-30T00:00:00.000Z",
      }]),
      [other.id]: entry(other, recent, []),
    }));
  }, [miami, second]);
  for (const url of [
    "https://api.weather.gov/**",
    "https://earthquake.usgs.gov/**",
    "https://www.gdacs.org/**",
    "https://eonet.gsfc.nasa.gov/**",
    "https://services.swpc.noaa.gov/**",
    "https://api.open-meteo.com/**",
  ]) {
    await page.route(url, (route) => route.fulfill({ status: 503 }));
  }
  await page.goto("/");
  await expect(page.locator("[data-stale]:visible")).toHaveCount(2);
  await expect(page.locator("[data-location][data-worldwide]")).toHaveCount(0);
});

test("offline equal-time NOAA snapshots use feed completion order", async ({ page }) => {
  const second = { ...miami, id: "second", name: "Second" };
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [miami, second]);
  await page.addInitScript(([first, other]) => {
    const source = "NOAA Space Weather Prediction Center";
    const asOf = "2026-12-29T17:00:00.000Z";
    const entry = (location, order, alerts) => ({
      alerts, asOf, coverageAsOf: asOf, feedCoverage: { [source]: asOf },
      feedOrder: { [source]: order }, missing: [],
      lat: location.lat, lon: location.lon, radiusKm: null,
    });
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [first.id]: entry(first, 9, []),
      [other.id]: entry(other, 8, [{
        id: "old-noaa", ids: ["old-noaa"], source, area: "Worldwide",
        event: "Space weather warning", headline: "Old warning", severity: "Severe",
        effective: asOf, expires: "2026-12-30T00:00:00.000Z",
      }]),
    }));
  }, [miami, second]);
  await page.route("https://**/*", (route) => route.fulfill({ status: 503 }));
  await page.goto("/");
  await expect(page.locator("[data-stale]:visible")).toHaveCount(2);
  await expect(page.locator("[data-location][data-worldwide]")).toHaveCount(0);
});

test("retains cached NOAA alerts when another feed succeeds but NOAA fails", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-29T18:00:00.000Z"));
  await seed(page, [miami]);
  await page.addInitScript((location) => {
    const source = "NOAA Space Weather Prediction Center";
    const asOf = "2026-12-29T17:00:00.000Z";
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [{
          id: "saved-noaa", ids: ["saved-noaa"], source, area: "Worldwide",
          event: "Space weather warning", headline: "Saved NOAA warning", severity: "Severe",
          effective: asOf, expires: "2026-12-30T00:00:00.000Z",
        }],
        asOf, coverageAsOf: asOf, feedCoverage: { [source]: asOf }, missing: [],
        lat: location.lat, lon: location.lon, radiusKm: null,
      },
    }));
  }, miami);
  await stub(page, {
    weather: [weatherAlert("fresh-worldwide", {
      headline: "Fresh worldwide report",
      areaDesc: "Worldwide",
      sent: "2026-12-29T17:00:00.000Z",
      effective: "2026-12-29T17:00:00.000Z",
      expires: "2026-12-30T00:00:00.000Z",
    })],
  });
  await page.route("https://services.swpc.noaa.gov/**", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto("/");
  await expect(page.locator("[data-location][data-worldwide]")).toContainText(
    "Saved NOAA warning",
  );
  await expect(page.locator("[data-location][data-worldwide]")).toContainText(
    "Fresh worldwide report",
  );
  await expect(page.locator("[data-location][data-worldwide] [data-stale]"))
    .toContainText("may be stale");
});
