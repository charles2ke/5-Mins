import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  miami,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

const tokyo = {
  id: "tokyo",
  name: "Tokyo office",
  city: "Tokyo",
  country: "Japan",
  lat: 35.6762,
  lon: 139.6503,
  people: [],
};

function cachedNoaaAlert(headline) {
  return {
    id: "swpc-cached",
    ids: ["swpc-cached"],
    source: "NOAA Space Weather Prediction Center",
    sources: [{
      name: "NOAA Space Weather Prediction Center",
      url: "https://www.swpc.noaa.gov/noaa-scales-explanation",
    }],
    event: "Space weather warning",
    hazard: "other",
    severity: "Extreme",
    headline,
    area: "Worldwide",
    effective: "2026-05-11T04:00:00.000Z",
    expires: null,
    ongoing: null,
    url: "https://www.swpc.noaa.gov/noaa-scales-explanation",
  };
}

async function seedCachedMiami(page) {
  const asOf = "2026-05-11T05:30:00.000Z";
  await page.addInitScript(
    ({ locations, entry }) => {
      localStorage.setItem("5-mins.locations.v1", JSON.stringify(locations));
      localStorage.setItem(
        "5-mins.alerts.v1",
        JSON.stringify({ miami: entry }),
      );
    },
    {
      locations: [tokyo, miami],
      entry: {
        alerts: [cachedNoaaAlert("Cached NOAA bulletin")],
        asOf,
        coverageAsOf: asOf,
        feedCoverage: {},
        missing: [],
        lat: miami.lat,
        lon: miami.lon,
        radiusKm: null,
      },
    },
  );
}

async function stubTokyoSuccessMiamiFailure(page, firstNoaaResponse) {
  await stub(page);
  const feedRequests = new Map();
  await page.route(
    /^https:\/\/(earthquake\.usgs\.gov|www\.gdacs\.org|eonet\.gsfc\.nasa\.gov)\//,
    async (route) => {
      const origin = new URL(route.request().url()).origin;
      const count = (feedRequests.get(origin) ?? 0) + 1;
      feedRequests.set(origin, count);
      if (count === 1) {
        await route.fallback();
      } else {
        await route.abort();
      }
    },
  );
  await page.route("https://api.weather.gov/**", (route) => route.abort());
  let noaaRequests = 0;
  await page.route("https://services.swpc.noaa.gov/**", async (route) => {
    noaaRequests += 1;
    if (noaaRequests === 1 && firstNoaaResponse !== null) {
      await route.fulfill({ json: firstNoaaResponse });
    } else {
      await route.abort();
    }
  });
}

test("NWS transitive references leave only the newest explicit update", async ({
  page,
}) => {
  await stub(page, {
    weather: [
      weatherAlert("third", {
        messageType: "Update",
        references: [
          {
            identifier: "urn:oid:second",
            "@id": "https://api.weather.gov/alerts/urn:oid:second",
          },
        ],
        headline: "Newest explicit update",
      }),
      weatherAlert("second", {
        messageType: "Update",
        references: [{ identifier: "urn:oid:first" }],
      }),
      weatherAlert("first"),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page)).toContainText("Newest explicit update");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("5-mins.alerts.v1"));
    return saved?.miami?.alerts?.[0]?.ids ?? [];
  })).toContain("urn:oid:first");
});

test("NWS cyclic references do not hide warnings", async ({ page }) => {
  await stub(page, {
    weather: [
      weatherAlert("cycle-a", {
        references: [{ identifier: "urn:oid:cycle-b" }],
        headline: "Cycle warning A",
      }),
      weatherAlert("cycle-b", {
        references: [{ identifier: "urn:oid:cycle-a" }],
        headline: "Cycle warning B",
      }),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(2);
  await expect(activeAlerts(page)).toContainText(["Cycle warning A", "Cycle warning B"]);
  const ids = await page.evaluate(() => {
    const entry = JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami;
    return entry.alerts.map((alert) => alert.ids);
  });
  expect(ids).toEqual([["urn:oid:cycle-a"], ["urn:oid:cycle-b"]]);
});

test("NOAA self-referencing corrected extensions remain visible", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  const entry = (issued, serial, text) => ({
    product_id: `WARK05-${serial}`,
    issue_datetime: issued,
    message: `Space Weather Message Code: WARK05\r\nSerial Number: ${serial}\r\n\r\n${text}\r\n`,
  });
  await stub(page, {
    space: [
      entry(
        "2026-05-11 05:00:00.000",
        2280,
        "EXTENDED WARNING: Geomagnetic K-index of 5 expected\r\nExtension to Serial Number: 2280\r\nNow Valid Until: 2026 May 11 2100 UTC",
      ),
      entry(
        "2026-05-11 04:00:00.000",
        2280,
        "WARNING: Geomagnetic K-index of 5 expected\r\nValid To: 2026 May 11 1500 UTC",
      ),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page)).toContainText(
    "Geomagnetic K-index of 5 expected",
  );
  await expect(activeAlerts(page)).toContainText("Space weather extended warning");
});

test("NOAA later separate extension supersedes a self-referencing correction", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  const entry = (issued, serial, text) => ({
    product_id: `WARK05-${serial}`,
    issue_datetime: issued,
    message: `Space Weather Message Code: WARK05\r\nSerial Number: ${serial}\r\n\r\n${text}\r\n`,
  });
  await stub(page, {
    space: [
      entry(
        "2026-05-11 06:00:00.000",
        2281,
        "EXTENDED WARNING: Newest separate extension\r\nExtension to Serial Number: 2280\r\nNow Valid Until: 2026 May 11 2200 UTC",
      ),
      entry(
        "2026-05-11 05:00:00.000",
        2280,
        "EXTENDED WARNING: Geomagnetic K-index of 5 expected\r\nExtension to Serial Number: 2280\r\nNow Valid Until: 2026 May 11 2100 UTC",
      ),
      entry(
        "2026-05-11 04:00:00.000",
        2279,
        "WARNING: Original unreferenced warning\r\nValid To: 2026 May 11 1500 UTC",
      ),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(2);
  await expect(
    activeAlerts(page).filter({ hasText: "Newest separate extension" }),
  ).toHaveCount(1);
  await expect(
    activeAlerts(page).filter({ hasText: "Original unreferenced warning" }),
  ).toHaveCount(1);
});

test("NOAA newer reference without Serial Number suppresses the target", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await stub(page, {
    space: [
      {
        product_id: "WARK05-extension",
        issue_datetime: "2026-05-11 05:00:00.000",
        message:
          "Space Weather Message Code: WARK05\r\n\r\nEXTENDED WARNING: Newer extension without issuer serial\r\nExtension to Serial Number: 2280\r\nNow Valid Until: 2026 May 11 2200 UTC\r\n",
      },
      {
        product_id: "WARK05-2280",
        issue_datetime: "2026-05-11 04:00:00.000",
        message:
          "Space Weather Message Code: WARK05\r\nSerial Number: 2280\r\n\r\nWARNING: Superseded original target\r\nValid To: 2026 May 11 1500 UTC\r\n",
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page)).toContainText(
    "Newer extension without issuer serial",
  );
  await expect(activeAlerts(page)).not.toContainText("Superseded original target");
});

test("NOAA older reference does not suppress a newer target message", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await stub(page, {
    space: [
      {
        product_id: "WARK05-2280",
        issue_datetime: "2026-05-11 05:00:00.000",
        message:
          "Space Weather Message Code: WARK05\r\nSerial Number: 2280\r\n\r\nWARNING: Newer target message\r\nValid To: 2026 May 11 2100 UTC\r\n",
      },
      {
        product_id: "WARK05-2279",
        issue_datetime: "2026-05-11 04:00:00.000",
        message:
          "Space Weather Message Code: WARK05\r\nSerial Number: 2279\r\n\r\nEXTENDED WARNING: Older reference\r\nExtension to Serial Number: 2280\r\nNow Valid Until: 2026 May 11 2000 UTC\r\n",
      },
    ],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(2);
  await expect(
    activeAlerts(page).filter({ hasText: "Newer target message" }),
  ).toHaveCount(1);
  await expect(
    activeAlerts(page).filter({ hasText: "Older reference" }),
  ).toHaveCount(1);
});

test("an NWS update without an identifier retains its direct reference", async ({
  page,
}) => {
  const update = weatherAlert("update", {
    messageType: "Update",
    references: [{ identifier: "urn:oid:original" }],
  });
  delete update.properties.id;
  await stub(page, { weather: [update, weatherAlert("original")] });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  const ids = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.alerts.v1")).miami.alerts[0].ids,
  );
  expect(ids).toContain("urn:oid:original");
});

test("explicit sameAs identifiers take priority over fuzzy place and time", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const now = Date.now();
    const explicit = mergeAlerts([
      {
        id: "usgs",
        source: "USGS",
        hazard: "earthquake",
        severity: "Severe",
        effective: new Date(now).toISOString(),
        position: { lat: 0, lon: 0 },
      },
      {
        id: "gdacs-explicit",
        source: "GDACS global disaster alerts",
        hazard: "earthquake",
        severity: "Severe",
        effective: new Date(now).toISOString(),
        position: { lat: 0, lon: 2 },
      },
      {
        id: "eonet-explicit",
        source: "NASA EONET natural events",
        hazard: "earthquake",
        severity: "Unknown",
        effective: new Date(now).toISOString(),
        position: { lat: 0, lon: 0 },
        sameAs: "gdacs-explicit",
      },
    ]);
    return explicit.map(({ ids }) => ids);
  });

  expect(result).toEqual([
    ["usgs"],
    ["gdacs-explicit", "eonet-explicit"],
  ]);
});

test("fresh NOAA from a filtered-out location replaces cached worldwide alerts", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await seedCachedMiami(page);
  await stubTokyoSuccessMiamiFailure(page, [{
    product_id: "WARK05-2290",
    issue_datetime: "2026-05-11 05:45:00.000",
    message:
      "Space Weather Message Code: WARK05\r\n\r\nWARNING: Fresh filtered NOAA bulletin\r\n",
  }]);
  await page.goto("/?city=miami");

  const worldwide = page.locator('[data-location][data-worldwide]');
  await expect(page.locator('[data-location-id="miami"]')).toHaveCount(1);
  await expect(worldwide).toContainText("Fresh filtered NOAA bulletin");
  await expect(worldwide).not.toContainText("Cached NOAA bulletin");
});

test("does not show worldwide alerts when no place matches the filters", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await seedCachedMiami(page);
  await stubTokyoSuccessMiamiFailure(page, [{
    product_id: "WARK05-2291",
    issue_datetime: "2026-05-11 05:45:00.000",
    message:
      "Space Weather Message Code: WARK05\r\n\r\nWARNING: Fresh filtered NOAA bulletin\r\n",
  }]);
  await page.goto("/?country=canada");

  await expect(page.locator("[data-location][data-worldwide]")).toHaveCount(0);
  await expect(page.getByText("No location matches the selected filters.")).toBeVisible();
});

test("a partial refresh missing NOAA does not supersede cached worldwide alerts", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await seedCachedMiami(page);
  await stubTokyoSuccessMiamiFailure(page, null);
  await page.goto("/");

  await expect(page.locator('[data-location][data-worldwide]')).toContainText(
    "Cached NOAA bulletin",
  );
});

test("an empty successful NOAA response supersedes cached worldwide alerts", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await seedCachedMiami(page);
  await stubTokyoSuccessMiamiFailure(page, []);
  await page.goto("/");

  await expect(page.locator('[data-location-id="miami"]')).toHaveCount(1);
  await expect(page.locator('[data-location][data-worldwide]')).toHaveCount(0);
});

test("the latest completed NOAA response wins over slower unrelated feeds", async ({
  page,
}) => {
  await page.clock.setFixedTime("2026-05-11T06:00:00Z");
  await stub(page);
  let noaaRequests = 0;
  await page.route("https://services.swpc.noaa.gov/**", async (route) => {
    noaaRequests += 1;
    const first = noaaRequests === 1;
    if (!first) await new Promise((resolve) => setTimeout(resolve, 100));
    await route.fulfill({
      json: [{
        product_id: first ? "WARK05-early" : "WARK05-late",
        issue_datetime: first
          ? "2026-05-11 05:44:00.000"
          : "2026-05-11 05:45:00.000",
        message: `Space Weather Message Code: WARK05\r\n\r\nWARNING: ${
          first ? "Earlier NOAA response" : "Latest NOAA response"
        }\r\n`,
      }],
    });
  });
  let gdacsRequests = 0;
  await page.route("https://www.gdacs.org/**", async (route) => {
    gdacsRequests += 1;
    if (gdacsRequests === 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await route.fallback();
  });
  await seed(page, [tokyo, miami]);
  await page.goto("/");

  const worldwide = page.locator('[data-location][data-worldwide]');
  await expect(worldwide).toContainText("Latest NOAA response");
  await expect(worldwide).not.toContainText("Earlier NOAA response");
});
