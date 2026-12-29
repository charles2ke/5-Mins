import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  miami,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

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
