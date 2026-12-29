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
  await page.locator("[data-alerts] [data-alert]").scrollIntoViewIfNeeded();
  await expect.poll(() => seenRank(page, "severe")).toBe(1);
  expect(await seenRank(page, "extreme")).toBe(Infinity);

  await page.getByRole("checkbox", { name: "Extreme", exact: true }).check();
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(2);
  await page.locator("[data-alerts] [data-alert]").first().scrollIntoViewIfNeeded();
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
  await page.locator("[data-alerts] [data-alert]").scrollIntoViewIfNeeded();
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
  await card.locator("[data-alerts] [data-alert]").scrollIntoViewIfNeeded();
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

test("records only viewport alerts and updates after scrolling and resizing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 320 });
  const alerts = Array.from({ length: 12 }, (_, index) =>
    weatherAlert(`viewport-${index}`),
  );
  await stub(page, { weather: alerts });
  await seed(page, [miami]);
  await page.goto("/");

  const rows = page.locator("[data-alerts] [data-alert]");
  await expect(rows).toHaveCount(alerts.length);
  expect(await seenRank(page, "viewport-11")).toBe(Infinity);

  await rows.first().scrollIntoViewIfNeeded();
  await expect.poll(() => seenRank(page, "viewport-0")).toBe(0);
  expect(await seenRank(page, "viewport-11")).toBe(Infinity);

  await page.evaluate(() => window.scrollTo(0, 0));
  const requiredHeight = await rows.last().evaluate((row) =>
    Math.ceil(row.getBoundingClientRect().bottom + 1),
  );
  await page.setViewportSize({ width: 800, height: requiredHeight });
  await expect.poll(() => seenRank(page, "viewport-11")).toBe(0);
});

test("uses scroll and resize fallbacks without ResizeObserver", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: undefined,
    });
  });
  await page.setViewportSize({ width: 800, height: 320 });
  await stub(page, { weather: [weatherAlert("no-resize-observer")] });
  await seed(page, [miami]);
  await page.goto("/");

  const alert = page.locator("[data-alerts] [data-alert]");
  await expect(alert).toHaveCount(1);
  expect(await seenRank(page, "no-resize-observer")).toBe(Infinity);
  await alert.scrollIntoViewIfNeeded();
  await expect.poll(() => seenRank(page, "no-resize-observer")).toBe(0);
});
