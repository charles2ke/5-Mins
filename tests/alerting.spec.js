import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  ago,
  attach,
  DAY,
  gdacsEvent,
  gdacsTime,
  HOUR,
  miami,
  MINUTE,
  pastAlerts,
  seed,
  stub,
  usgsQuake,
  weatherAlert,
} from "./alerting-helpers.js";

/* ---------------------------------------------------------------- merging */

test("preserves concurrent check-ins and explicit resets in storage", async ({
  page,
}) => {
  await page.goto("/");

  const result = await page.evaluate(async () => {
    const { saveCheckIns, STORAGE_KEY } = await import("/assets/js/store.js");
    const ada = {
      id: "ada",
      name: "Ada Lovelace",
      contact: "ada@example.com",
      safeAt: "2026-01-01T10:00:00.000Z",
    };
    const alan = {
      id: "alan",
      name: "Alan Turing",
      contact: "+1 (305) 555 0134",
      safeAt: null,
    };
    const location = {
      id: "miami",
      name: "Miami home",
      lat: 25.7617,
      lon: -80.1918,
      watch: { radiusKm: null, minSeverity: "", hazards: [], critical: false },
      people: [ada, alan],
      alertIds: ["current"],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([location]));

    const stale = JSON.parse(JSON.stringify(location));
    stale.people[0].safeAt = null;
    stale.people[1].safeAt = "2026-01-01T10:01:00.000Z";
    stale.alertIds = ["stale"];

    const freshLocation = JSON.parse(JSON.stringify(location));
    freshLocation.alertIds = ["fresh-from-another-tab"];
    localStorage.setItem(STORAGE_KEY, JSON.stringify([freshLocation]));

    await saveCheckIns(stale, localStorage, "alan");

    const afterPersonChange = JSON.parse(
      localStorage.getItem(STORAGE_KEY),
    )[0];

    await saveCheckIns(location, localStorage, null, true, true);
    const afterReset = JSON.parse(localStorage.getItem(STORAGE_KEY))[0];

    return { afterPersonChange, afterReset };
  });

  expect(result.afterPersonChange.people[0].safeAt).toBe(
    "2026-01-01T10:00:00.000Z",
  );
  expect(result.afterPersonChange.people[1].safeAt).toBe(
    "2026-01-01T10:01:00.000Z",
  );
  expect(result.afterPersonChange.alertIds).toEqual([
    "fresh-from-another-tab",
  ]);
  expect(result.afterReset.people.map(({ safeAt }) => safeAt)).toEqual([
    null,
    null,
  ]);
  expect(result.afterReset.alertIds.slice().sort()).toEqual([
    "current",
    "fresh-from-another-tab",
  ]);
});

test("merges one earthquake from three feeds and credits each source", async ({
  page,
}, testInfo) => {
  const quake = ago(3 * HOUR);
  await stub(page, {
    usgs: [usgsQuake("main", quake)],
    gdacs: [
      gdacsEvent("EQ", 11, { fromdate: gdacsTime(new Date(+quake + 20_000)) }),
    ],
    eonet: [
      {
        id: "EONET_9",
        title: "Earthquake near Miami",
        closed: null,
        categories: [{ id: "earthquakes", title: "Earthquakes" }],
        sources: [
          {
            id: "GDACS",
            url: "https://www.gdacs.org/report.aspx?eventtype=EQ&eventid=11",
          },
        ],
        geometry: [
          { date: quake.toISOString(), type: "Point", coordinates: [-80.3, 25.4] },
        ],
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("[data-alert]")).toHaveCount(1);
  await expect(page.locator("[data-alert-source]")).toHaveText(
    "USGS Earthquake Hazards Program + GDACS global disaster alerts + NASA EONET natural events",
  );
  await expect(page.locator("[data-alert-link]")).toHaveCount(3);
  await expect(page.locator(".map-marker")).toHaveAttribute(
    "aria-label",
    /1 active alert$/,
  );
  await expect(page.locator("#map-summary")).toContainText(
    "1 alert in the last 7 days across 1 location",
  );
  await attach(page, testInfo, "merged-earthquake");
});

test("keeps an aftershock and a distant earthquake apart", async ({ page }) => {
  const quake = ago(3 * HOUR);
  await stub(page, {
    usgs: [
      usgsQuake("main", quake),
      usgsQuake("aftershock", new Date(+quake + 3 * MINUTE), 5.1),
    ],
    gdacs: [
      gdacsEvent("EQ", 11, { fromdate: gdacsTime(quake) }),
      gdacsEvent("EQ", 12, { fromdate: gdacsTime(quake) }, [-84, 22]),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("[data-alert]")).toHaveCount(3);
  await expect(
    page.locator("[data-alert-source]", { hasText: "+" }),
  ).toHaveCount(1);
});

/* ----------------------------------------------------------------- expiry */

test("separates active alerts from expired ones", async ({ page }, testInfo) => {
  await stub(page, {
    weather: [
      weatherAlert("active"),
      weatherAlert("old", {
        event: "Tornado Warning",
        sent: ago(6 * DAY).toISOString(),
        effective: ago(6 * DAY).toISOString(),
        expires: ago(5 * DAY).toISOString(),
      }),
    ],
    usgs: [usgsQuake("yesterday", ago(2 * DAY))],
    // Current in GDACS: its last report is no end time.
    gdacs: [gdacsEvent("FL", 21), gdacsEvent("VO", 22, { iscurrent: "false" })],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(2);
  await expect(activeAlerts(page).first()).toContainText("Hurricane Warning");
  await expect(page.locator("[data-alert-countdown]").first()).toHaveText(
    /^Expires in (6 h|5 h \d+ min)$/,
  );
  await expect(activeAlerts(page).nth(1)).toContainText("Still open at the source");

  await expect(pastAlerts(page)).toHaveCount(3);
  await expect(pastAlerts(page).first()).toBeHidden();
  await page.locator("[data-history-summary]").click();
  await expect(pastAlerts(page).filter({ hasText: "Tornado" })).toContainText(
    "Ended:",
  );
  await expect(page.locator(".map-marker")).toHaveAttribute(
    "aria-label",
    /2 active alerts$/,
  );
  await attach(page, testInfo, "active-and-historical");
});

test("moves an alert to the history the moment it expires", async ({ page }) => {
  await page.clock.install();
  await stub(page, {
    weather: [weatherAlert("soon", { expires: ago(-10 * MINUTE).toISOString() })],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(page.locator("[data-location-severity]")).toHaveText("Extreme");
  await expect(page.locator("[data-warn-actions]")).toBeVisible();

  await page.clock.runFor(11 * MINUTE);
  await expect(activeAlerts(page)).toHaveCount(0);
  await expect(pastAlerts(page)).toHaveCount(1);
  await expect(page.locator("[data-location-severity]")).toBeHidden();
  await expect(page.locator("[data-warn-actions]")).toBeHidden();
});

test("follows updates and cancellations of a weather warning", async ({ page }) => {
  const feeds = await stub(page, {
    weather: [weatherAlert("first", { expires: ago(-HOUR).toISOString() })],
  });
  await seed(page, [
    { ...miami, alertIds: ["urn:oid:first"], people: [{ ...miami.people[0], safeAt: ago(HOUR).toISOString() }] },
  ]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);

  const references = [
    { "@id": "https://api.weather.gov/alerts/urn:oid:first", identifier: "urn:oid:first" },
  ];
  feeds.weather = [
    weatherAlert("second", { messageType: "Update", references, headline: "Extended" }),
    ...feeds.weather,
  ];
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.locator("[data-alert]")).toHaveCount(1);
  await expect(activeAlerts(page)).toContainText("Extended");
  // The same warning, extended: nobody has to check in again.
  await expect(page.locator("[data-person-safety]")).toBeVisible();

  feeds.weather = [
    weatherAlert("third", {
      messageType: "Cancel",
      references: [...references, { identifier: "urn:oid:second" }],
    }),
    ...feeds.weather,
  ];
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(activeAlerts(page)).toHaveCount(0);
  await expect(pastAlerts(page)).toHaveCount(1);
});

test("shows what to do and where to find help", async ({ page }) => {
  await stub(page, { weather: [weatherAlert("active")] });
  await seed(page, [miami]);
  await page.goto("/");

  await page.getByText("What to do: Storm and wind").click();
  await expect(page.locator("[data-checklists] li").first()).toBeVisible();
  await expect(page.locator("[data-checklists]")).toContainText(
    "use the lowest floor only if it is not at risk of flooding",
  );
  await expect(
    page.getByRole("link", { name: "Red Cross open shelters" }),
  ).toBeVisible();
});

test("does not revive an event that GDACS ended", async ({ page }) => {
  const seen = ago(5 * DAY);
  const cyclone = (id, offset) => ({
    id,
    title: "Tropical cyclone",
    closed: null,
    sources: [{ id: "GDACS", url: "https://www.gdacs.org/report.aspx?eventtype=TC&eventid=41" }],
    categories: [{ id: "severeStorms", title: "Severe Storms" }],
    geometry: [
      {
        date: ago(offset).toISOString(),
        type: "Point",
        coordinates: [-80.35, 25.45],
      },
    ],
  });
  const feeds = await stub(page, {
    gdacs: [
      gdacsEvent("TC", 41, {
        alertlevel: "Red",
        fromdate: gdacsTime(ago(6 * DAY)),
        todate: gdacsTime(seen),
        iscurrent: "false",
      }),
    ],
    eonet: [cyclone("EONET_1", 5 * DAY - HOUR)],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(pastAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page)).toHaveCount(0);

  // A sighting from today does say that it is still going on.
  feeds.gdacs[0].properties.todate = gdacsTime(ago(12 * HOUR));
  feeds.eonet = [cyclone("EONET_1", HOUR)];
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(activeAlerts(page)).toHaveCount(1);
});

test("follows space weather watches, extensions and cancellations", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  const entry = (issue_datetime, code, serial, text) => ({
    product_id: `${code}-${serial}`,
    issue_datetime,
    message: `Space Weather Message Code: ${code}\r\nSerial Number: ${serial}\r\n\r\n${text}\r\n`,
  });
  await stub(page, {
    space: [
      entry(
        "2026-05-09 18:00:00.000",
        "WATA50",
        8,
        "WATCH: Geomagnetic Storm Category G4 Predicted\r\nMay 10:  None (Below G1)   May 11:  G4 (Severe)   May 12:  None (Below G1)\r\nTHIS SUPERSEDES ANY/ALL PRIOR WATCHES IN EFFECT",
      ),
      entry(
        "2026-05-09 02:00:00.000",
        "WATA20",
        7,
        "WATCH: Geomagnetic Storm Category G1 Predicted\r\nMay 11:  G1 (Minor)",
      ),
      entry(
        "2026-05-11 05:00:00.000",
        "WARK07",
        21,
        "CANCEL WARNING: Geomagnetic K-index of 7 expected\r\nCancel Serial Number: 20",
      ),
      entry(
        "2026-05-11 01:00:00.000",
        "WARK07",
        20,
        "WARNING: Geomagnetic K-index of 7 expected\r\nValid To: 2026 May 11 1500 UTC\r\nNOAA Scale: G3",
      ),
      entry(
        "2026-05-11 03:00:00.000",
        "WARK04",
        31,
        "EXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 30\r\nNow Valid Until: 2026 May 11 2100 UTC",
      ),
      entry(
        "2026-05-11 02:00:00.000",
        "WARK04",
        30,
        "WARNING: Geomagnetic K-index of 4 expected\r\nValid To: 2026 May 11 0900 UTC",
      ),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(2);
  await expect(activeAlerts(page).first()).toContainText("Category G4 Predicted");
  await expect(
    activeAlerts(page).locator("[data-alert-countdown]"),
  ).toHaveText(["Expires in 18 h", "Expires in 15 h"]);
  await expect(pastAlerts(page)).toHaveCount(1);
  await expect(pastAlerts(page)).toContainText("Space weather cancel warning");
});

/* ------------------------------------------------------ location settings */

test("limits a location by radius, severity and hazard, and keeps it", async ({
  page,
}, testInfo) => {
  await stub(page, {
    weather: [
      weatherAlert("storm"),
      weatherAlert("minor", { event: "Wind Advisory", severity: "Minor" }),
    ],
    usgs: [usgsQuake("quake", ago(HOUR))],
    // About 250 km away.
    gdacs: [gdacsEvent("TC", 31, {}, [-80.2, 23.5])],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(4);

  await page.goto("/setup.html");
  await page.getByText("Alert settings:").click();
  const radius = page.getByLabel("Radius in km");
  await radius.fill("3");
  await page.getByRole("button", { name: "Save alert settings" }).click();
  await expect(page.locator("[data-watch-error]")).toContainText("between 10 and 5000");

  await radius.fill("150");
  await page.getByLabel("Minimum severity").selectOption("Severe");
  await page.getByRole("checkbox", { name: "Storm and wind" }).check();
  await page.getByRole("button", { name: "Save alert settings" }).click();
  await expect(page.locator("[data-watch-status]")).toHaveText("Saved.");
  await attach(page, testInfo, "location-alert-settings");

  await page.reload();
  await expect(page.locator("[data-watch-summary]")).toHaveText(
    "150 km · Severe or worse · Storm and wind",
  );

  const usgsRequest = page.waitForRequest("https://earthquake.usgs.gov/**");
  await page.goto("/");
  expect(new URL((await usgsRequest).url()).searchParams.get("maxradiuskm")).toBe(
    "150",
  );
  await expect(page.locator("[data-alert]")).toHaveCount(1);
  await expect(page.locator("[data-alert]")).toContainText("Hurricane Warning");
  await expect(page.locator("[data-alert-status]")).toContainText(
    "2 hidden by this location's alert settings.",
  );
});

test("does not let an older alert refresh replace same-ID setup results", async ({
  page,
}) => {
  await stub(page, {
    weather: [weatherAlert("old", { headline: "Old alert refresh" })],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(activeAlerts(page)).toContainText("Old alert refresh");

  let releaseOld;
  const oldHeld = new Promise((resolve) => {
    releaseOld = resolve;
  });
  let weatherCalls = 0;
  let oldFulfilled = false;
  await page.route("https://api.weather.gov/**", async (route) => {
    weatherCalls += 1;
    if (weatherCalls === 1) {
      await oldHeld;
      await route.fulfill({
        headers: { "x-refresh-order": "old" },
        json: {
          features: [weatherAlert("old", { headline: "Old alert refresh" })],
        },
      });
      oldFulfilled = true;
      return;
    }
    await route.fulfill({
      headers: { "x-refresh-order": "new" },
      json: {
        features: [weatherAlert("new", { headline: "New setup refresh" })],
      },
    });
  });

  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.getByRole("button", { name: "Refreshing\u2026" })).toBeDisabled();
  const oldResponse = page.waitForResponse(
    (response) =>
      response.url().startsWith("https://api.weather.gov/") &&
      response.headers()["x-refresh-order"] === "old",
  );

  const changed = {
    ...miami,
    lat: 26.1,
    lon: -80.4,
    watch: { radiusKm: 250, minSeverity: "", hazards: [], critical: false },
  };
  await page.evaluate((location) => {
    const value = JSON.stringify([location]);
    localStorage.setItem("5-mins.locations.v1", value);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "5-mins.locations.v1",
        newValue: value,
      }),
    );
  }, changed);

  await expect(activeAlerts(page)).toContainText("New setup refresh");
  await expect(activeAlerts(page)).not.toContainText("Old alert refresh");
  await expect(page.getByRole("button", { name: "Refresh alerts" })).toBeEnabled();

  const newCache = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("5-mins.alerts.v1"));
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0];
    return { entry: saved.miami, location };
  });
  expect(newCache.entry.lat).toBe(26.1);
  expect(newCache.entry.lon).toBe(-80.4);
  expect(newCache.entry.radiusKm).toBe(250);
  expect(newCache.entry.alerts[0].headline).toContain("New setup refresh");
  expect(newCache.location.alertIds).toContain("urn:oid:new");
  expect(newCache.location.alertIds).not.toContain("urn:oid:old");

  releaseOld();
  await expect.poll(() => oldFulfilled).toBe(true);
  const oldResponseResult = await oldResponse;
  await oldResponseResult.finished();
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const saved = JSON.parse(localStorage.getItem("5-mins.alerts.v1"));
          const locations = JSON.parse(
            localStorage.getItem("5-mins.locations.v1"),
          );
          return (
            saved?.miami?.lat === 26.1 &&
            saved?.miami?.lon === -80.4 &&
            saved?.miami?.radiusKm === 250 &&
            saved?.miami?.alerts?.[0]?.headline?.includes(
              "New setup refresh",
            ) &&
            locations?.[0]?.alertIds?.includes("urn:oid:new") &&
            !locations?.[0]?.alertIds?.includes("urn:oid:old")
          );
        }),
      { timeout: 2000 },
    )
    .toBe(true);
  await expect(activeAlerts(page)).toContainText("New setup refresh");
  await expect(activeAlerts(page)).not.toContainText("Old alert refresh");
  await expect(page.getByRole("button", { name: "Refresh alerts" })).toBeEnabled();

  const cacheAfterOld = await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("5-mins.alerts.v1"));
    const location = JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0];
    return { entry: saved.miami, location };
  });
  expect(cacheAfterOld.entry.lat).toBe(26.1);
  expect(cacheAfterOld.entry.lon).toBe(-80.4);
  expect(cacheAfterOld.entry.radiusKm).toBe(250);
  expect(cacheAfterOld.entry.alerts[0].headline).toContain("New setup refresh");
  expect(cacheAfterOld.location.alertIds).toContain("urn:oid:new");
  expect(cacheAfterOld.location.alertIds).not.toContain("urn:oid:old");
});

/* ------------------------------------------------------- export and import */

test("moves everything to a fresh browser with a file", async ({
  page,
  browser,
}) => {
  const watch = {
    radiusKm: 150,
    minSeverity: "Severe",
    hazards: ["storm"],
    critical: true,
  };
  await stub(page);
  await seed(page, [{ ...miami, watch, alertIds: ["seen"] }]);
  await page.goto("/setup.html");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export to a file" }).click(),
  ]);
  const path = await download.path();
  expect(await readFile(path, "utf8")).not.toContain("alertIds");

  const context = await browser.newContext();
  const fresh = await context.newPage();
  await stub(fresh);
  await fresh.goto("/setup.html");
  await fresh.locator("#import-input").setInputFiles(path);
  await expect(fresh.locator("#import-list li")).toContainText("Miami home: 1 person");
  // Nothing is stored before it is confirmed.
  await expect(fresh.locator("[data-location]")).toHaveCount(0);
  await fresh.getByRole("button", { name: "Import", exact: true }).click();
  await expect(fresh.locator("[data-location]")).toHaveCount(1);

  await fresh.reload();
  await expect(fresh.locator("[data-person-contact]")).toHaveText("ada@example.com");
  await expect(fresh.locator("[data-watch-summary]")).toHaveText(
    "150 km · Severe or worse · Storm and wind · critical",
  );
  await context.close();
});

test("moves everything with a link and offers a QR code", async ({
  page,
  browser,
}, testInfo) => {
  await stub(page);
  await seed(page, [{ ...miami, name: "Zoë’s 家" }]);
  await page.goto("/setup.html");
  await page.getByRole("button", { name: "Show link and QR code" }).click();
  await expect(page.locator("#qr-code svg")).toBeVisible();
  await attach(page, testInfo, "export-link-and-qr-code");
  const link = await page.getByLabel("Import link").inputValue();

  const context = await browser.newContext();
  const fresh = await context.newPage();
  await stub(fresh);
  await fresh.goto(link);
  await expect(fresh.locator("#import-list li")).toContainText("Zoë’s 家: 1 person");
  expect(new URL(fresh.url()).hash).toBe("");
  await fresh.getByRole("button", { name: "Import", exact: true }).click();
  await expect(fresh.locator("[data-location-name]")).toHaveText("Zoë’s 家");
  await context.close();
});

test("an open page does not undo an import from another tab", async ({
  page,
  context,
}) => {
  await stub(context, { weather: [weatherAlert("active")] });
  await page.goto("/setup.html");
  await page.evaluate((value) => {
    localStorage.setItem("5-mins.locations.v1", value);
  }, JSON.stringify([miami]));
  const home = await context.newPage();
  await home.goto("/");
  await expect(activeAlerts(home)).toHaveCount(1);

  await page.reload();
  await page.locator("#import-input").setInputFiles({
    name: "export.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        app: "5-mins",
        version: 1,
        locations: [{ ...miami, id: "tokyo", name: "Tokyo office", lat: 35.7, lon: 139.7 }],
      }),
    ),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();

  // The home page picks the import up by itself, and saving keeps it.
  await expect(home.locator("[data-location-name]", { hasText: "Tokyo office" })).toBeVisible();
  await home.getByRole("button", { name: "I'm safe: Ada Lovelace" }).first().click();
  await page.reload();
  await expect(page.locator("[data-location]")).toHaveCount(2);
});

test("refuses a file that is not an export", async ({ page }) => {
  await stub(page);
  await page.goto("/setup.html");
  await page.locator("#import-input").setInputFiles({
    name: "other.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"locations":[]}'),
  });
  await expect(page.locator("#transfer-error")).toHaveText(
    "This is not a 5-Mins export.",
  );
  await expect(page.locator("#import-preview")).toBeHidden();
});

/* ---------------------------------------------------------------- offline */

test("shows the last alerts as stale when reopened offline", async ({
  page,
  context,
}, testInfo) => {
  await stub(context, { weather: [weatherAlert("active")] });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(page.locator("#stale-banner")).toBeHidden();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    while (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  await context.unrouteAll();
  await context.setOffline(true);
  await page.reload();

  await expect(activeAlerts(page)).toContainText("Hurricane Warning");
  await expect(page.locator("#stale-banner")).toContainText(
    /saved alerts as of \d{1,2}:\d{2}.*may be stale/,
  );
  await expect(page.locator("[data-stale]")).toHaveText(
    /^Alerts as of \d{1,2}:\d{2}.*, may be stale\.$/,
  );
  await expect(page.locator("#refresh-status")).toContainText("Not updated");
  await expect(page.locator("[data-warn-email]")).toHaveAttribute(
    "href",
    /may%20be%20out%20of%20date/,
  );
  await attach(page, testInfo, "offline-stale-alerts");
});

test("keeps a saved warning when only its feed failed", async ({ page }) => {
  await stub(page, { weather: [weatherAlert("active")] });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);

  const refresh = page.getByRole("button", { name: "Refresh alerts" });
  await page.route("https://api.weather.gov/**", (route) => route.abort());
  await refresh.click();
  await expect(activeAlerts(page)).toHaveCount(0);
  await expect(page.locator("[data-alert-status]")).toContainText(
    "US National Weather Service:",
  );

  await page.route(/^https:\/\//, (route) => route.abort());
  await refresh.click();
  await expect(activeAlerts(page)).toContainText("Hurricane Warning");
  await expect(page.locator("[data-stale]")).toBeVisible();
});

test("names the feeds that are missing from the saved alerts", async ({ page }) => {
  await stub(page);
  await page.route("https://api.weather.gov/**", (route) => route.abort());
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("#refresh-status")).toContainText("Updated");

  await page.route(/^https:\/\//, (route) => route.abort());
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(page.locator("[data-alert-status]")).toContainText(
    "Missing from the saved alerts, so there may be more: US National Weather Service.",
  );
});

test("does not claim there are no alerts when only space weather answers", async ({
  page,
}) => {
  await stub(page);
  await page.route(
    /^https:\/\/(api\.weather\.gov|earthquake\.usgs\.gov|www\.gdacs\.org|eonet\.gsfc\.nasa\.gov)\//,
    (route) => route.abort(),
  );
  await seed(page, [miami]);
  await page.goto("/");

  const status = page.locator("[data-alert-status]");
  await expect(status).toContainText(
    "No alerts from the feeds that answered. This does not mean there are none.",
  );
  await expect(status).not.toContainText("No alerts in the last");
  await expect(page.locator("#map-summary")).toContainText("alerts may be missing");
  await expect(page.locator(".map-marker")).toHaveAttribute(
    "aria-label",
    /some feeds unavailable$/,
  );
});

test("does not claim there are no alerts when nothing could be loaded", async ({
  page,
}) => {
  await page.route(/^https:\/\//, (route) => route.abort());
  await seed(page, [miami]);
  await page.goto("/");

  await expect(page.locator("#stale-banner")).toContainText(
    "This does not mean there are none.",
  );
  await expect(page.locator("[data-alert-status]")).toContainText(
    "Alerts could not be loaded.",
  );
  await expect(page.locator("[data-alert-status]")).not.toContainText("No alerts");
});
