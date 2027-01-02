import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  ago,
  HOUR,
  miami,
  MINUTE,
  pastAlerts,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

test("flags expired NWS message text while its event stays active, including offline reload", async ({
  page,
}) => {
  await page.clock.install();
  await stub(page, {
    weather: [weatherAlert("original", {
      expires: ago(-10 * MINUTE).toISOString(),
      ends: ago(-HOUR).toISOString(),
    })],
  });
  await seed(page, [miami]);
  await page.goto("/");

  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page).locator("[data-message-stale]")).toBeHidden();
  await page.clock.runFor(11 * MINUTE);
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page).locator("[data-message-stale]")).toBeVisible();
  await expect(activeAlerts(page)).toContainText("text may be out of date");
  await expect(pastAlerts(page)).toHaveCount(0);

  const feedUrls = [
    "https://api.weather.gov/**",
    "https://earthquake.usgs.gov/**",
    "https://www.gdacs.org/**",
    "https://eonet.gsfc.nasa.gov/**",
    "https://services.swpc.noaa.gov/**",
  ];
  for (const url of feedUrls) {
    await page.route(url, (route) => route.fulfill({ status: 400 }));
  }
  await page.reload();
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page).locator("[data-message-stale]")).toBeVisible();
  await expect(pastAlerts(page)).toHaveCount(0);

  for (const url of feedUrls) await page.unroute(url);
  await stub(page, {
    weather: [weatherAlert("update", {
      messageType: "Update",
      references: [{ identifier: "urn:oid:original" }],
      expires: ago(-30 * MINUTE).toISOString(),
      ends: ago(-HOUR).toISOString(),
    })],
  });
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page)).toContainText("Headline of update");
  await expect(activeAlerts(page).locator("[data-message-stale]")).toBeHidden();
});

test("does not mark a message stale without a valid expiration", async ({ page }) => {
  await stub(page, {
    weather: [weatherAlert("no-expiry", {
      expires: null,
      ends: ago(-HOUR).toISOString(),
    })],
  });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect(activeAlerts(page).locator("[data-message-stale]")).toBeHidden();
});

test("flags expired NWS message text in shared warnings", async ({ page }) => {
  await page.clock.install();
  await stub(page, {
    weather: [weatherAlert("shared", {
      expires: ago(-10 * MINUTE).toISOString(),
      ends: ago(-HOUR).toISOString(),
    })],
  });
  await seed(page, [
    { ...miami, people: [{ id: "p1", name: "Ana", contact: "ana@example.com" }] },
  ]);
  await page.goto("/");

  const email = page.locator("[data-warn-email]");
  await expect(email).toHaveAttribute("href", /^mailto:/);
  const body = async () => decodeURIComponent(await email.getAttribute("href"));
  expect(await body()).not.toContain("message has expired");
  await page.clock.runFor(11 * MINUTE);
  await expect.poll(body).toContain("message has expired and may be out of date");
});
