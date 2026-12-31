import { expect, test } from "@playwright/test";
import {
  ago,
  attach,
  gdacsEvent,
  HOUR,
  miami,
  seed,
  stub,
} from "./alerting-helpers.js";

test("refuses transitive merges when the outer reports do not match", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const alerts = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const hour = 60 * 60 * 1000;
    const effective = new Date(Date.now() - hour).toISOString();
    const report = (source, id, lon) => ({
      id,
      source,
      hazard: "storm",
      severity: "Severe",
      effective,
      position: { lat: 0, lon },
    });
    return mergeAlerts([
      report("Feed A", "a", 0),
      report("Feed B", "b", 2.2),
      report("Feed C", "c", 4.4),
    ]).map(({ source, ids }) => ({ source, ids }));
  });

  expect(alerts).toHaveLength(2);
  expect(alerts).toContainEqual({ source: "Feed A + Feed B", ids: ["a", "b"] });
  expect(alerts).toContainEqual({ source: "Feed C", ids: ["c"] });
});

test("a recent report without updated time outlives a GDACS end for one day", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const merged = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const { activeUntil } = await import("/assets/js/alerts.js");
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const alerts = mergeAlerts([
      {
        id: "gdacs-event",
        source: "GDACS global disaster alerts",
        hazard: "storm",
        severity: "Severe",
        effective: new Date(now - 3 * hour).toISOString(),
        expires: new Date(now - 2 * hour).toISOString(),
        ongoing: false,
        position: { lat: 25, lon: -80 },
      },
      {
        id: "recent-report",
        sameAs: "gdacs-event",
        source: "Recent report feed",
        hazard: "storm",
        severity: "Unknown",
        effective: new Date(now - hour).toISOString(),
        ongoing: true,
        position: { lat: 25, lon: -80 },
      },
    ]);
    return {
      alert: alerts[0],
      activeUntil: activeUntil(alerts[0]),
      expectedUntil: Date.parse(
        new Date(now - hour).toISOString(),
      ) + 24 * hour,
    };
  });

  expect(merged.alert.source).toBe(
    "GDACS global disaster alerts + Recent report feed",
  );
  expect(merged.alert.ongoing).toBeNull();
  expect(merged.alert.expires).toBeNull();
  expect(merged.alert.updated).not.toBeNull();
  expect(merged.activeUntil).toBe(merged.expectedUntil);
});

test("an open GDACS event stays active when EONET has closed it", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const lifecycle = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const { activeUntil } = await import("/assets/js/alerts.js");
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const effective = new Date(now - 5 * hour).toISOString();
    const [alert] = mergeAlerts([
      {
        id: "gdacs-open",
        source: "GDACS global disaster alerts",
        hazard: "storm",
        severity: "Severe",
        effective,
        updated: new Date(now - 4 * hour).toISOString(),
        ongoing: true,
        position: { lat: 25, lon: -80 },
      },
      {
        id: "eonet-closed",
        source: "NASA EONET natural events",
        hazard: "storm",
        severity: "Unknown",
        effective,
        updated: new Date(now - hour).toISOString(),
        expires: new Date(now - hour).toISOString(),
        ongoing: false,
        position: { lat: 25, lon: -80 },
      },
    ]);
    return { ongoing: alert.ongoing, activeUntil: activeUntil(alert) };
  });

  expect(lifecycle).toEqual({
    ongoing: true,
    activeUntil: Number.POSITIVE_INFINITY,
  });
});

test("EONET earthquakes expire 24 hours after their last report", async ({
  page,
}) => {
  await page.clock.install();
  await stub(page, {
    eonet: [
      {
        id: "EONET_quake",
        title: "Earthquake",
        closed: null,
        categories: [{ id: "earthquakes", title: "Earthquakes" }],
        geometry: [
          {
            date: ago(HOUR).toISOString(),
            type: "Point",
            coordinates: [-80.3, 25.4],
          },
        ],
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await page.clock.runFor(25 * HOUR);
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(0);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
});

test("USGS earthquakes expire 24 hours after the latest event revision", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-05-11T06:00:00Z") });
  await stub(page, {
    usgs: [{
      id: "usgs-revised-quake",
      geometry: { type: "Point", coordinates: [-80.3, 25.4, 10] },
      properties: {
        mag: 6.2,
        place: "40 km SW of Miami, Florida",
        time: Date.parse("2026-05-09T06:00:00Z"),
        updated: Date.parse("2026-05-10T07:00:00Z"),
        title: "M 6.2 - 40 km SW of Miami, Florida",
        url: "https://earthquake.usgs.gov/earthquakes/eventpage/usgs-revised-quake",
      },
    }],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await page.clock.fastForward(2 * HOUR);
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(0);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
});

test("background alerts notify for a recent revision of an older severe USGS quake", async ({
  page,
}) => {
  const updated = Date.now() - HOUR;
  await stub(page, {
    usgs: [{
      id: "usgs-revised-severe-quake",
      geometry: { type: "Point", coordinates: [-80.3, 25.4, 10] },
      properties: {
        mag: 6.2,
        place: "40 km SW of Miami, Florida",
        time: Date.now() - 2 * 24 * HOUR,
        updated,
        title: "M 6.2 - 40 km SW of Miami, Florida",
        url: "https://earthquake.usgs.gov/earthquakes/eventpage/usgs-revised-severe-quake",
      },
    }],
  });
  await page.goto("/setup.html");

  const notifications = await page.evaluate(async () => {
    const { savePlaces } = await import("/assets/js/watch-db.js");
    const { checkPlaces } = await import("/assets/js/background.js");
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([{
      id: "miami",
      name: "Miami home",
      lat: 25.7617,
      lon: -80.1918,
      watch: { minSeverity: "Severe", hazards: ["earthquake"] },
    }]));
    await savePlaces();

    const attempts = [];
    await checkPlaces({
      showNotification: async (title) => attempts.push(title),
    });
    return attempts;
  });

  expect(notifications).toEqual([
    "Severe: Magnitude 6.2 earthquake — Miami home",
  ]);
});

test("a closed EONET event moves to history and remains in the saved alerts", async ({
  page,
}, testInfo) => {
  const event = {
    id: "EONET_fire",
    title: "Wildfire",
    closed: null,
    categories: [{ id: "wildfires", title: "Wildfires" }],
    geometry: [{
      date: ago(2 * HOUR).toISOString(),
      type: "Point",
      coordinates: [-80.3, 25.4],
    }],
  };
  await stub(page);
  await page.route("https://eonet.gsfc.nasa.gov/**", (route) => {
    const status = new URL(route.request().url()).searchParams.get("status");
    return route.fulfill({
      json: { events: event.closed && status === "open" ? [] : [event] },
    });
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toContainText("Wildfire");

  event.closed = ago(HOUR).toISOString();
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(0);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toContainText("Wildfire");
  await page.locator("[data-history-summary]").click();
  await expect(page.locator("[data-past-alerts] [data-alert]")).toBeVisible();
  await attach(page, testInfo, "closed-eonet-history");
  const saved = await page.evaluate(async () => {
    const { loadLocations } = await import("/assets/js/store.js");
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return loadSavedAlerts(loadLocations()[0]).alerts;
  });
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ id: "eonet-EONET_fire", expires: event.closed });
});

test("the home expiry scheduler ends a recent sighting after its 24-hour window", async ({
  page,
}) => {
  await page.clock.install();
  await stub(page, {
    gdacs: [
      gdacsEvent(
        "TC",
        41,
        {
          fromdate: new Date(Date.now() - 3 * HOUR).toISOString(),
          todate: new Date(Date.now() - 2 * HOUR).toISOString(),
          iscurrent: "false",
        },
      ),
    ],
    eonet: [
      {
        id: "EONET_storm",
        sources: [{ id: "GDACS", url: "https://www.gdacs.org/report.aspx?eventtype=TC&eventid=41" }],
        title: "Storm",
        closed: null,
        categories: [{ id: "severeStorms", title: "Severe storms" }],
        geometry: [
          {
            date: ago(HOUR).toISOString(),
            type: "Point",
            coordinates: [-80.35, 25.45],
          },
        ],
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await page.clock.runFor(25 * HOUR);
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(0);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
});

test("reconsiders a future source end on screen and in saved alerts", async ({
  page,
}) => {
  await page.clock.install();
  await stub(page, {
    gdacs: [
      gdacsEvent("TC", 42, {
        fromdate: ago(3 * HOUR).toISOString(),
        todate: ago(-2 * HOUR).toISOString(),
        iscurrent: "true",
      }),
    ],
    eonet: [
      {
        id: "EONET_future_end",
        title: "Storm",
        closed: null,
        categories: [{ id: "severeStorms", title: "Severe storms" }],
        geometry: [
          {
            date: ago(HOUR).toISOString(),
            type: "Point",
            coordinates: [-80.35, 25.45],
          },
        ],
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);

  await page.clock.runFor(3 * HOUR);
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(0);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
  const savedIsActive = await page.evaluate(async () => {
    const { loadLocations } = await import("/assets/js/store.js");
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    const { isActive } = await import("/assets/js/alerts.js");
    return isActive(loadSavedAlerts(loadLocations()[0]).alerts[0]);
  });
  expect(savedIsActive).toBe(false);
});

test("a merged future end retires open IDs and reopening resets safety", async ({ page }) => {
  await page.clock.install();
  const feeds = await stub(page, {
    gdacs: [gdacsEvent("TC", 42, {
      fromdate: ago(3 * HOUR).toISOString(),
      todate: ago(-2 * HOUR).toISOString(),
      iscurrent: "true",
    })],
    eonet: [{
      id: "EONET_future_end", title: "Storm", closed: null,
      categories: [{ id: "severeStorms", title: "Severe storms" }],
      geometry: [{ date: ago(HOUR).toISOString(), type: "Point", coordinates: [-80.35, 25.45] }],
    }],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await page.getByRole("button", { name: "I'm safe: Ada Lovelace" }).click();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0]);
  await expect.poll(async () => (await stored()).people[0].safeAt).not.toBeNull();
  await page.clock.fastForward(3 * HOUR);
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
  await expect.poll(async () => (await stored()).alertIds).toEqual([]);
  feeds.gdacs[0].properties.todate = ago(-4 * HOUR).toISOString();
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await expect.poll(async () => (await stored()).people[0].safeAt).toBeNull();
});

test("the newest qualifying open sighting determines the merged lifetime", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const lifetime = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const { activeUntil } = await import("/assets/js/alerts.js");
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const report = (source, id, updated, extra = {}) => ({
      source,
      id,
      hazard: "storm",
      severity: "Severe",
      effective: new Date(now - 5 * hour).toISOString(),
      updated: new Date(now - updated * hour).toISOString(),
      position: { lat: 25, lon: -80 },
      ...extra,
    });
    const [alert] = mergeAlerts([
      report("Feed A", "a", 4, {
        ongoing: false,
        expires: new Date(now - 4 * hour).toISOString(),
      }),
      report("Feed B", "b", 3, { ongoing: true }),
      report("Feed C", "c", 1, { ongoing: true }),
    ]);
    return { actual: activeUntil(alert), expected: now + 23 * hour };
  });
  expect(lifetime.actual).toBe(lifetime.expected);
});

test("replaces refreshed components while carrying only the failed feed", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const saved = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const { loadSavedAlerts, saveAlerts } = await import(
      "/assets/js/alert-cache.js"
    );
    const location = {
      id: "cache-test",
      lat: 25,
      lon: -80,
    };
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const effective = new Date(now - 3 * hour).toISOString();
    const gdacs = (headline, updated) => ({
      id: "gdacs-fire",
      source: "GDACS global disaster alerts",
      hazard: "wildfire",
      severity: "Severe",
      headline,
      effective,
      updated: new Date(updated).toISOString(),
      position: { lat: 25, lon: -80 },
      url: "https://www.gdacs.org/",
    });
    const eonet = {
      id: "eonet-fire",
      source: "NASA EONET natural events",
      hazard: "wildfire",
      severity: "Unknown",
      headline: "cached EONET component",
      effective,
      updated: new Date(now - 2 * hour).toISOString(),
      ongoing: true,
      position: { lat: 25, lon: -80 },
      url: "https://eonet.gsfc.nasa.gov/",
    };
    const asOf = new Date(now - hour).toISOString();
    await saveAlerts(
      location,
      { alerts: mergeAlerts([gdacs("old GDACS component", now - 2 * hour), eonet]), asOf },
      [location],
    );
    await saveAlerts(
      location,
      {
        alerts: mergeAlerts([gdacs("new GDACS component", now)]),
        asOf: new Date(now).toISOString(),
        missing: ["NASA EONET natural events"],
      },
      [location],
    );
    const result = loadSavedAlerts(location);
    return {
      source: result.alerts[0].source,
      headlines: result.alerts[0].components.map(({ headline }) => headline),
      asOf: result.asOf,
      expectedAsOf: asOf,
    };
  });

  expect(saved.source).toBe(
    "GDACS global disaster alerts + NASA EONET natural events",
  );
  expect(saved.headlines).toEqual([
    "new GDACS component",
    "cached EONET component",
  ]);
  expect(saved.asOf).toBe(saved.expectedAsOf);
});

test("drops ambiguous legacy merged cards but keeps a known single-feed card", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const { loadSavedAlerts, saveAlerts } = await import(
      "/assets/js/alert-cache.js"
    );
    const storageKey = "5-mins.alerts.v1";
    const now = Date.now();
    const effective = new Date(now - 3 * 60 * 60 * 1000).toISOString();
    const asOf = new Date(now - 60 * 60 * 1000).toISOString();
    const mixedLocation = { id: "legacy-mixed", lat: 25, lon: -80 };
    const mixed = {
      id: "gdacs-fire",
      ids: ["gdacs-fire", "eonet-fire"],
      source: "GDACS global disaster alerts + NASA EONET natural events",
      sources: [
        { name: "GDACS global disaster alerts", url: "https://www.gdacs.org/" },
        { name: "NASA EONET natural events", url: "https://eonet.gsfc.nasa.gov/" },
      ],
      hazard: "wildfire",
      severity: "Severe",
      headline: "legacy mixed card",
      effective,
      ongoing: true,
      position: { lat: 25, lon: -80 },
    };
    const singleLocation = { id: "legacy-single", lat: 25, lon: -80 };
    const single = {
      id: "eonet-fire",
      ids: ["eonet-fire"],
      source: "NASA EONET natural events",
      sources: [
        { name: "NASA EONET natural events", url: "https://eonet.gsfc.nasa.gov/" },
      ],
      hazard: "wildfire",
      severity: "Unknown",
      headline: "legacy EONET card",
      effective,
      ongoing: true,
      position: { lat: 25, lon: -80 },
    };
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        [mixedLocation.id]: {
          alerts: [mixed],
          asOf,
          missing: [],
          lat: mixedLocation.lat,
          lon: mixedLocation.lon,
          radiusKm: null,
        },
        [singleLocation.id]: {
          alerts: [single],
          asOf,
          missing: [],
          lat: singleLocation.lat,
          lon: singleLocation.lon,
          radiusKm: null,
        },
      }),
    );
    await saveAlerts(
      mixedLocation,
      {
        alerts: mergeAlerts([
          {
            id: "gdacs-fire",
            source: "GDACS global disaster alerts",
            hazard: "wildfire",
            severity: "Severe",
            headline: "fresh GDACS component",
            effective,
            position: { lat: 25, lon: -80 },
          },
        ]),
        asOf: new Date(now).toISOString(),
        missing: ["NASA EONET natural events"],
      },
      [mixedLocation, singleLocation],
    );

    await saveAlerts(
      singleLocation,
      {
        alerts: [],
        asOf: new Date(now).toISOString(),
        missing: ["NASA EONET natural events"],
      },
      [mixedLocation, singleLocation],
    );

    const mixedSaved = loadSavedAlerts(mixedLocation);
    const singleSaved = loadSavedAlerts(singleLocation);
    return {
      mixedHeadlines: mixedSaved.alerts.map(({ headline }) => headline),
      mixedMissing: mixedSaved.missing,
      singleHeadlines: singleSaved.alerts.map(({ headline }) => headline),
      singleMissing: singleSaved.missing,
    };
  });

  expect(result.mixedHeadlines).toEqual(["fresh GDACS component"]);
  expect(result.mixedMissing).toEqual(["NASA EONET natural events"]);
  expect(result.singleHeadlines).toEqual(["legacy EONET card"]);
  expect(result.singleMissing).toEqual([]);
});

test("saved cache identity includes the location radius", async ({ page }) => {
  await page.goto("/setup.html");
  const loaded = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import(
      "/assets/js/alert-cache.js"
    );
    const location = {
      id: "cache-test",
      lat: 25,
      lon: -80,
      watch: { radiusKm: 500 },
    };
    await saveAlerts(
      location,
      { alerts: [], asOf: new Date().toISOString() },
      [location],
    );
    return loadSavedAlerts({ ...location, watch: { radiusKm: 700 } });
  });

  expect(loaded).toBeNull();
});

test("rejects cache entries from before radius identity was recorded", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const loaded = await page.evaluate(async () => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    localStorage.setItem(
      "5-mins.alerts.v1",
      JSON.stringify({
        legacy: {
          alerts: [],
          asOf: new Date().toISOString(),
          missing: [],
          lat: 25,
          lon: -80,
        },
      }),
    );
    return loadSavedAlerts({ id: "legacy", lat: 25, lon: -80 });
  });

  expect(loaded).toBeNull();
});

test("cache age includes prior coverage even when a successful feed was empty", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const saved = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import(
      "/assets/js/alert-cache.js"
    );
    const location = { id: "cache-test", lat: 25, lon: -80 };
    const now = Date.now();
    const oldAsOf = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const newAsOf = new Date(now).toISOString();
    await saveAlerts(
      location,
      {
        alerts: [
          {
            id: "weather-warning",
            ids: ["weather-warning"],
            source: "US National Weather Service",
            sources: [{ name: "US National Weather Service", url: "" }],
          },
        ],
        asOf: oldAsOf,
      },
      [location],
    );
    await saveAlerts(
      location,
      {
        alerts: [],
        asOf: newAsOf,
        missing: ["NASA EONET natural events"],
      },
      [location],
    );
    return { ...loadSavedAlerts(location), oldAsOf };
  });

  expect(saved.alerts).toEqual([]);
  expect(saved.asOf).toBe(saved.oldAsOf);
});

test("cache age resets when the failed feed was already uncovered", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const saved = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import(
      "/assets/js/alert-cache.js"
    );
    const location = { id: "cache-test", lat: 25, lon: -80 };
    const now = Date.now();
    const oldAsOf = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const newAsOf = new Date(now).toISOString();
    await saveAlerts(
      location,
      {
        alerts: [],
        asOf: oldAsOf,
        missing: ["NASA EONET natural events"],
      },
      [location],
    );
    await saveAlerts(
      location,
      {
        alerts: [],
        asOf: newAsOf,
        missing: ["NASA EONET natural events"],
      },
      [location],
    );
    return { ...loadSavedAlerts(location), oldAsOf };
  });

  expect(saved.asOf).not.toBe(saved.oldAsOf);
});
