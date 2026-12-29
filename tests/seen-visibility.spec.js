import { expect, test } from "@playwright/test";
import { miami, seed, stub, weatherAlert } from "./alerting-helpers.js";

async function seenRank(page, id) {
  return page.evaluate(async (alertId) => {
    const { loadSeen } = await import("/assets/js/watch-db.js");
    return (await loadSeen())("miami", alertId);
  }, `urn:oid:${id}`);
}

test("records an alert when a severity filter reveals it", async ({ page }) => {
  await stub(page, {
    weather: [
      weatherAlert("extreme"),
      weatherAlert("severe", { severity: "Severe" }),
    ],
  });
  await seed(page, [miami]);
  await page.goto("/?severity=severe");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await expect.poll(() => seenRank(page, "severe")).toBe(1);
  expect(await seenRank(page, "extreme")).toBe(Infinity);

  await page.getByRole("checkbox", { name: "Extreme", exact: true }).check();
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(2);
  await expect.poll(() => seenRank(page, "extreme")).toBe(0);
});

test("records alerts when a hidden page becomes visible", async ({ page }) => {
  await page.addInitScript(() => {
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    globalThis.showPageForTest = () => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await stub(page, { weather: [weatherAlert("hidden")] });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  expect(await seenRank(page, "hidden")).toBe(Infinity);

  await page.evaluate(() => globalThis.showPageForTest());
  await expect.poll(() => seenRank(page, "hidden")).toBe(0);
});

test("does not record alerts in a collapsed location until it is expanded", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    globalThis.showPageForTest = () => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await stub(page, { weather: [weatherAlert("collapsed")] });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);

  const card = page.locator('[data-location-id="miami"]');
  await card.locator("[data-location-summary]").click();
  await expect(card.locator("[data-location-details]")).toHaveJSProperty(
    "open",
    false,
  );

  await page.evaluate(() => globalThis.showPageForTest());
  expect(await seenRank(page, "collapsed")).toBe(Infinity);

  await card.locator("[data-location-summary]").click();
  await expect(card.locator("[data-location-details]")).toHaveJSProperty(
    "open",
    true,
  );
  await expect.poll(() => seenRank(page, "collapsed")).toBe(0);
});

test("keeps a card folded when the page renders before its toggle event", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    globalThis.foldAndRenderForTest = () => {
      document.querySelector('[data-location-id="miami"] summary').click();
      // Renders synchronously, ahead of the queued toggle event.
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });
  await stub(page, { weather: [weatherAlert("raced")] });
  await seed(page, [miami]);
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);

  await page.evaluate(() => globalThis.foldAndRenderForTest());
  await expect(
    page.locator('[data-location-id="miami"] [data-location-details]'),
  ).toHaveJSProperty("open", false);
  expect(await seenRank(page, "raced")).toBe(Infinity);
});
