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

const safeSince = () => ({
  ...miami,
  people: [{ ...miami.people[0], safeAt: ago(HOUR).toISOString() }],
});

const storedLocation = (page) =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0],
  );

const extension = (id) =>
  weatherAlert("extended", {
    messageType: "Update",
    references: [{ identifier: `urn:oid:${id}` }],
  });

test("feed coverage uses the wall clock when the monotonic timer lags", async ({
  page,
}) => {
  await stub(page);
  await page.goto("/setup.html");
  const times = await page.evaluate(async () => {
    const { fetchAlerts } = await import("/assets/js/alerts.js");
    performance.now = () => -60 * 60 * 1000;
    const before = Date.now();
    const { feedCoverage } = await fetchAlerts({ lat: 25.7617, lon: -80.1918 });
    return { before, after: Date.now(), values: Object.values(feedCoverage) };
  });

  expect(times.values.length).toBeGreaterThan(0);
  for (const value of times.values) {
    expect(value).toBeGreaterThanOrEqual(times.before);
    expect(value).toBeLessThanOrEqual(times.after);
  }
});

test("a warning first seen expired resets check-ins once extended", async ({
  page,
}) => {
  const feeds = await stub(page, {
    weather: [weatherAlert("over", { expires: ago(MINUTE).toISOString() })],
  });
  await seed(page, [safeSince()]);
  await page.goto("/");
  await expect(pastAlerts(page)).toHaveCount(1);
  expect((await storedLocation(page)).alertIds ?? []).toEqual([]);
  expect((await storedLocation(page)).people[0].safeAt).not.toBeNull();

  feeds.weather = [extension("over")];
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect
    .poll(async () => (await storedLocation(page)).people[0].safeAt)
    .toBeNull();
});

test("a warning that expires on screen resets check-ins once extended", async ({
  page,
}) => {
  await page.clock.install();
  const feeds = await stub(page, {
    weather: [
      weatherAlert("soon", { expires: ago(-10 * MINUTE).toISOString() }),
    ],
  });
  await seed(page, [{ ...safeSince(), alertIds: ["urn:oid:soon"] }]);
  await page.goto("/");
  await expect(activeAlerts(page)).toHaveCount(1);
  expect((await storedLocation(page)).people[0].safeAt).not.toBeNull();

  // Not runFor: that would also run out the storage lock's own timeout.
  await page.clock.fastForward(11 * MINUTE);
  await expect(activeAlerts(page)).toHaveCount(0);
  await expect
    .poll(async () => (await storedLocation(page)).alertIds)
    .toEqual([]);

  feeds.weather = [extension("soon")];
  await page.getByRole("button", { name: "Refresh alerts" }).click();
  await expect(activeAlerts(page)).toHaveCount(1);
  await expect
    .poll(async () => (await storedLocation(page)).people[0].safeAt)
    .toBeNull();
});
