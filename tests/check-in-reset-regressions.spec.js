import { expect, test } from "@playwright/test";

test("check-in reset re-evaluates fresh alert IDs and preserves removals", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { saveCheckIns, STORAGE_KEY } = await import("/assets/js/store.js");
    const base = {
      id: "miami",
      name: "Miami",
      lat: 25,
      lon: -80,
      watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: "2026-01-01T10:00:00.000Z" }],
    };
    const run = (storedIds, snapshotIds, desiredIds, resetGroups, clear) => {
      const location = {
        ...base,
        people: base.people.map((person) => ({ ...person })),
        alertIds: snapshotIds,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify([{ ...base, alertIds: storedIds }]));
      location.alertIds = desiredIds;
      const resolved = saveCheckIns(
        location,
        localStorage,
        null,
        clear,
        true,
        snapshotIds,
        resetGroups,
      );
      return resolved
        ? { alertIds: resolved.alertIds, safeAt: resolved.people[0].safeAt }
        : null;
    };

    const freshReset = run(["old"], ["old"], ["old", "new"], [["new"]], true);
    const concurrentReset = run(["old", "new"], ["old"], ["old", "new"], [["new"]], true);
    const removal = run(["old", "concurrent"], ["old"], [], null, false);
    return { freshReset, concurrentReset, removal };
  });

  expect(result.freshReset).toEqual({ alertIds: ["old", "new"], safeAt: null });
  expect(result.concurrentReset).toEqual({
    alertIds: ["old", "new"],
    safeAt: "2026-01-01T10:00:00.000Z",
  });
  expect(result.removal).toEqual({
    alertIds: ["concurrent"],
    safeAt: "2026-01-01T10:00:00.000Z",
  });
});

test("failed check-in storage save is reported without a false success", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const resolved = await page.evaluate(async () => {
    const { saveCheckIns, STORAGE_KEY } = await import("/assets/js/store.js");
    const location = {
      id: "miami",
      name: "Miami",
      lat: 25,
      lon: -80,
      watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: "2026-12-29T15:00:00.000Z" }],
      alertIds: ["new"],
    };
    const storage = {
      getItem: (key) => key === STORAGE_KEY
        ? JSON.stringify([location])
        : null,
      setItem: () => { throw new DOMException("Storage unavailable", "QuotaExceededError"); },
    };
    return saveCheckIns(location, storage, null, true, true, ["old"], [["new"]]);
  });
  expect(resolved).toBeNull();
});

test("delayed refresh preserves IDs and check-ins added while it is pending", async ({
  page,
}) => {
  const safeAt = "2026-12-29T15:00:00.000Z";
  await page.clock.setFixedTime(new Date("2026-12-29T16:00:00.000Z"));
  const oldWeatherPayload = [{
      properties: {
        id: "urn:oid:old",
        event: "Hurricane Warning",
        severity: "Extreme",
        headline: "Original warning",
        areaDesc: "Miami-Dade, FL",
        sent: "2026-12-29T15:00:00.000Z",
        effective: "2026-12-29T15:00:00.000Z",
        expires: "2026-12-30T15:00:00.000Z",
      },
  }];
  let weatherGate = null;
  let weatherRequests = 0;
  await page.route("https://api.weather.gov/**", async (route) => {
    weatherRequests += 1;
    if (weatherRequests === 1) {
      await route.fulfill({ json: { features: oldWeatherPayload } });
      return;
    }
    await weatherGate;
    await route.fulfill({ json: { features: [] } });
  });
  await page.route("https://earthquake.usgs.gov/**", (route) =>
    route.fulfill({ json: { features: [] } }),
  );
  await page.route("https://www.gdacs.org/**", (route) =>
    route.fulfill({ json: { features: [] } }),
  );
  await page.route("https://eonet.gsfc.nasa.gov/**", (route) =>
    route.fulfill({ json: { events: [] } }),
  );
  await page.route("https://services.swpc.noaa.gov/**", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("https://api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        current: {
          temperature_2m: 27,
          apparent_temperature: 29,
          relative_humidity_2m: 70,
          precipitation: 0,
          weather_code: 2,
          wind_speed_10m: 14,
          is_day: 1,
        },
        daily: { temperature_2m_max: 30, temperature_2m_min: 22 },
      },
    }),
  );

  await page.addInitScript((value) => {
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([value]));
  }, {
    id: "miami",
    name: "Miami home",
    lat: 25.7617,
    lon: -80.1918,
    watch: { hazards: [], radiusKm: null, minSeverity: "", critical: false },
    people: [{
      id: "ada",
      name: "Ada Lovelace",
      contact: "ada@example.com",
      safeAt,
    }],
    alertIds: ["urn:oid:old"],
  });

  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toContainText("Original warning");
  await expect(page.getByRole("button", { name: "Refresh alerts" })).toBeEnabled();
  const initialIds = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0].alertIds,
  );
  expect(initialIds).toEqual(["urn:oid:old"]);

  let releaseWeather;
  weatherGate = new Promise((resolve) => { releaseWeather = resolve; });

  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.getByRole("button", { name: "Refreshing\u2026" })).toBeDisabled();

  await page.evaluate(({ safeAt }) => {
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0];
    location.alertIds = ["urn:oid:old", "concurrent"];
    location.people[0].safeAt = safeAt;
    const value = JSON.stringify([location]);
    localStorage.setItem("5-mins.locations.v1", value);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "5-mins.locations.v1",
      newValue: value,
    }));
  }, { safeAt });

  releaseWeather();
  await expect(page.getByRole("button", { name: "Refresh alerts" })).toBeEnabled();

  const resolved = await page.evaluate(() => {
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0];
    return { alertIds: location.alertIds, safeAt: location.people[0].safeAt };
  });
  expect(resolved).toEqual({
    alertIds: ["concurrent"],
    safeAt,
  });
});
