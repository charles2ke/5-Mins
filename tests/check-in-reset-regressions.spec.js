import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  miami,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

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
    const run = async (storedIds, snapshotIds, desiredIds, resetGroups, clear) => {
      const location = {
        ...base,
        people: base.people.map((person) => ({ ...person })),
        alertIds: snapshotIds,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify([{ ...base, alertIds: storedIds }]));
      location.alertIds = desiredIds;
      const resolved = await saveCheckIns(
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

    const freshReset = await run(["old"], ["old"], ["old", "new"], [["new"]], true);
    const concurrentReset = await run(["old", "new"], ["old"], ["old", "new"], [["new"]], true);
    const removal = await run(["old", "concurrent"], ["old"], [], null, false);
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

test("parallel check-ins from separate tabs preserve both people", async ({ page }) => {
  const secondTab = await page.context().newPage();
  await Promise.all([page.goto("/setup.html"), secondTab.goto("/setup.html")]);
  const base = {
    id: "miami",
    name: "Miami",
    lat: 25,
    lon: -80,
    watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
    people: [
      { id: "ada", name: "Ada", contact: "ada@example.com", safeAt: null },
      { id: "alan", name: "Alan", contact: "alan@example.com", safeAt: null },
    ],
    alertIds: ["active"],
  };
  await page.evaluate((location) => {
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([location]));
  }, base);

  const savePerson = async ({ id, safeAt }) => {
    const { saveCheckIns } = await import("/assets/js/store.js");
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0];
    location.people.find((person) => person.id === id).safeAt = safeAt;
    return saveCheckIns(location, localStorage, id);
  };
  const [first, second] = await Promise.all([
    page.evaluate(savePerson, { id: "ada", safeAt: "2026-12-29T17:00:00.000Z" }),
    secondTab.evaluate(savePerson, { id: "alan", safeAt: "2026-12-29T17:01:00.000Z" }),
  ]);
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0].people,
  );
  expect(saved.map(({ id, safeAt }) => [id, safeAt])).toEqual([
    ["ada", "2026-12-29T17:00:00.000Z"],
    ["alan", "2026-12-29T17:01:00.000Z"],
  ]);
  await secondTab.close();
});

test("check-in writes use call-time snapshots and skip invalidated work", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { saveCheckIns, STORAGE_KEY } = await import("/assets/js/store.js");
    const location = {
      id: "miami",
      name: "Miami",
      lat: 25,
      lon: -80,
      watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: null }],
      alertIds: ["active"],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([location]));
    location.people[0].safeAt = "2026-12-29T17:00:00.000Z";
    const pending = saveCheckIns(location, localStorage, "ada");
    location.people[0].safeAt = null;
    location.alertIds = ["changed-after-call"];
    const saved = await pending;

    localStorage.setItem(STORAGE_KEY, JSON.stringify([{
      ...saved,
      alertIds: ["new-alert"],
      people: [{ ...saved.people[0], safeAt: null }],
    }]));
    const staleClick = {
      ...saved,
      alertIds: ["active"],
      people: [{ ...saved.people[0], safeAt: "2026-12-29T17:02:00.000Z" }],
    };
    const staleResult = await saveCheckIns(
      staleClick,
      localStorage,
      "ada",
      false,
      false,
      null,
      null,
      null,
      ["active"],
    );
    const afterStaleClick = JSON.parse(localStorage.getItem(STORAGE_KEY))[0];

    const cancelledLocation = {
      ...location,
      alertIds: ["active"],
      people: [{ ...location.people[0], safeAt: "2026-12-29T17:01:00.000Z" }],
    };
    let current = true;
    const cancelled = saveCheckIns(
      cancelledLocation,
      localStorage,
      "ada",
      false,
      false,
      null,
      null,
      () => current,
    );
    current = false;
    const skipped = await cancelled;
    return {
      savedAt: saved.people[0].safeAt,
      savedAlertIds: saved.alertIds,
      staleResult,
      afterStaleClick: {
        alertIds: afterStaleClick.alertIds,
        safeAt: afterStaleClick.people[0].safeAt,
      },
      skipped,
      stored: JSON.parse(localStorage.getItem(STORAGE_KEY))[0].people[0].safeAt,
    };
  });
  expect(result).toEqual({
    savedAt: "2026-12-29T17:00:00.000Z",
    savedAlertIds: ["active"],
    staleResult: null,
    afterStaleClick: { alertIds: ["new-alert"], safeAt: null },
    skipped: null,
    stored: null,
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
    return await saveCheckIns(location, storage, null, true, true, ["old"], [["new"]]);
  });
  expect(resolved).toBeNull();
});

test("check-in is not written when IndexedDB cannot provide the cross-tab lock", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { saveCheckIns, STORAGE_KEY } = await import("/assets/js/store.js");
    const location = {
      id: "miami",
      name: "Miami",
      lat: 25,
      lon: -80,
      watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: null }],
      alertIds: ["active"],
    };
    const stored = JSON.stringify([location]);
    let writes = 0;
    const storage = {
      getItem: () => stored,
      setItem: () => { writes += 1; },
    };
    const open = indexedDB.open;
    indexedDB.open = () => { throw new DOMException("IndexedDB unavailable", "InvalidStateError"); };
    try {
      location.people[0].safeAt = "2026-12-29T17:00:00.000Z";
      const saved = await saveCheckIns(location, storage, "ada");
      return { saved, writes };
    } finally {
      indexedDB.open = open;
    }
  });
  expect(result).toEqual({ saved: null, writes: 0 });
});

test("failed safety check-in stays unchanged and reports the storage failure", async ({
  page,
}) => {
  const place = {
    ...miami,
    alertIds: ["urn:oid:active"],
    people: [{ ...miami.people[0], safeAt: null }],
  };
  await stub(page, { weather: [weatherAlert("active")] });
  await seed(page, [place]);
  await page.addInitScript(() => {
    Object.defineProperty(indexedDB, "open", {
      configurable: true,
      value: () => {
        throw new DOMException("IndexedDB unavailable", "InvalidStateError");
      },
    });
  });
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  await page.getByRole("button", { name: "I'm safe: Ada Lovelace" }).click();

  await expect(page.locator("[data-safety-summary]")).toContainText(
    "Could not save this safety check-in",
  );
  await expect(page.locator("[data-person-safety]")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "I'm safe: Ada Lovelace" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0].people[0].safeAt,
    ),
  ).toBeNull();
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
