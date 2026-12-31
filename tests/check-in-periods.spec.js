import { expect, test } from "@playwright/test";
import { activeAlerts, ago, HOUR, MINUTE, miami, seed, stub, weatherAlert } from "./alerting-helpers.js";

test("queued reconciliation checks every group after retirement and ignores stale expiry", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY } = await import("/assets/js/store.js");
    const now = Date.now();
    const place = {
      id: "miami", name: "Miami", lat: 25, lon: -80,
      alertIds: ["old"], alertValidity: { old: now - 1 }, alertsAsOf: now - 1000,
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: new Date(now - 10000).toISOString() }],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const retirement = reconcileCheckInAlerts("miami");
    const extension = reconcileCheckInAlerts("miami", {
      groups: [{ ids: ["new", "old"], until: now + 100000 }],
      asOf: now, partial: false, alertIdsAtStart: ["old"],
    });
    await retirement;
    const extended = await extension;
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
    stored[0].people[0].safeAt = new Date(now).toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    const stale = await reconcileCheckInAlerts("miami", {
      groups: [{ ids: ["old"], until: now - 1 }],
      asOf: now - 500, partial: false, alertIdsAtStart: ["old"],
    });
    const retired = await reconcileCheckInAlerts("miami");
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const sameRetirement = reconcileCheckInAlerts("miami");
    const sameIds = reconcileCheckInAlerts("miami", {
      groups: [{ ids: ["old"], until: now + 100000 }],
      asOf: now, partial: false, alertIdsAtStart: ["old"],
    });
    await sameRetirement;
    return {
      reset: extended.people[0].safeAt,
      ids: retired.alertIds,
      preserved: stale.people[0].safeAt,
      sameIdsReset: (await sameIds).people[0].safeAt,
    };
  });
  expect(result.reset).toBeNull();
  expect(result.ids).toEqual(["new", "old"]);
  expect(result.preserved).not.toBeNull();
  expect(result.sameIdsReset).toBeNull();
});

for (const legacy of [false, true]) {
test(`reopening after expiry resets check-ins (${legacy ? "legacy cache" : "saved validity"})`, async ({ page }) => {
  await page.clock.install();
  const feeds = await stub(page, {
    weather: [weatherAlert("original", { expires: ago(-10 * MINUTE).toISOString() })],
  });
  await seed(page, [{
    ...miami, alertIds: ["urn:oid:original"],
    people: [{ ...miami.people[0], safeAt: ago(HOUR).toISOString() }],
  }]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0]);
  expect((await saved()).people[0].safeAt).not.toBeNull();
  expect((await saved()).alertValidity["urn:oid:original"]).toEqual(expect.any(Number));
  await page.goto("/sources.html");
  if (legacy) {
    await page.evaluate(() => {
      const locations = JSON.parse(localStorage.getItem("5-mins.locations.v1"));
      delete locations[0].alertValidity;
      delete locations[0].alertsAsOf;
      localStorage.setItem("5-mins.locations.v1", JSON.stringify(locations));
    });
  }
  await page.clock.fastForward(11 * MINUTE);
  feeds.weather = [weatherAlert("extended", {
    messageType: "Update", references: [{ identifier: "urn:oid:original" }],
  })];
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  expect((await saved()).people[0].safeAt).toBeNull();
});
}

test("ended GDACS reports do not become open safety warnings", async ({ page }) => {
  const { gdacsEvent } = await import("./alerting-helpers.js");
  await stub(page, {
    gdacs: [gdacsEvent("TC", 41, {
      fromdate: ago(3 * HOUR).toISOString(),
      todate: ago(HOUR).toISOString(), iscurrent: "false",
    })],
  });
  await seed(page, [{
    ...miami, people: [{ ...miami.people[0], safeAt: ago(HOUR).toISOString() }],
  }]);
  await page.goto("/");
  await expect(page.locator("[data-past-alerts] [data-alert]")).toHaveCount(1);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0]);
  expect(saved.alertIds ?? []).toEqual([]);
  expect(saved.people[0].safeAt).not.toBeNull();
});
