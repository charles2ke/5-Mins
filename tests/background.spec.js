import { expect, test } from "@playwright/test";
import {
  activeAlerts,
  attach,
  ago,
  HOUR,
  miami,
  seed,
  stub,
  weatherAlert,
} from "./alerting-helpers.js";

// The default headless shell always denies notifications; full Chromium,
// installed by the same `playwright install chromium`, can grant them.
test.use({ channel: "chromium" });

test("notifies about a new alert while no page is open", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["notifications"], { origin: baseURL });
  const feeds = await stub(context, { weather: [weatherAlert("known")] });
  await seed(page, [
    { ...miami, watch: { hazards: ["storm", "tsunami"], critical: true } },
  ]);
  await page.goto("/");
  const knownAlert = activeAlerts(page);
  await expect(knownAlert).toHaveCount(1);
  await knownAlert.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { loadSeen } = await import("/assets/js/watch-db.js");
        return (await loadSeen())("miami", "urn:oid:known");
      }),
    )
    .toBe(0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const [worker] = context.serviceWorkers();
  expect(worker.url()).toContain("sw-background.js");

  const other = await context.newPage();
  await other.goto("about:blank");
  await page.close();
  expect(
    await worker.evaluate(async () => (await self.clients.matchAll()).length),
  ).toBe(0);

  const check = async () => {
    await worker.evaluate(async () => {
      const event = new PeriodicSyncEvent("periodicsync", { tag: "5-mins-check" });
      let work;
      event.waitUntil = (promise) => {
        work = promise;
      };
      self.dispatchEvent(event);
      await work;
    });
    return worker.evaluate(async () =>
      (await self.registration.getNotifications()).map((notification) => ({
        title: notification.title,
        body: notification.body,
        requireInteraction: notification.requireInteraction,
      })),
    );
  };

  // Seen on the page before it was closed.
  expect(await check()).toEqual([]);

  feeds.weather = [
    weatherAlert("new", { event: "Tsunami Warning" }),
    weatherAlert("filtered", { event: "Flood Warning" }),
    weatherAlert("mild", { event: "Wind Advisory", severity: "Minor" }),
    ...feeds.weather,
  ];
  expect(await check()).toEqual([
    {
      title: "Extreme: Tsunami Warning — Miami home",
      body: "Headline of new\nSource: US National Weather Service",
      requireInteraction: true,
    },
  ]);

  // A later, milder alert does not replace the one nobody has read yet.
  feeds.weather = [
    weatherAlert("later", { event: "High Wind Warning", severity: "Severe" }),
    ...feeds.weather,
  ];
  expect((await check()).map(({ title }) => title).sort()).toEqual([
    "Extreme: Tsunami Warning — Miami home",
    "Severe: High Wind Warning — Miami home",
  ]);

  // The same alert is not announced twice.
  await worker.evaluate(async () => {
    for (const shown of await self.registration.getNotifications()) shown.close();
  });
  expect(await check()).toEqual([]);

  const stored = await worker.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open("5-mins").onsuccess = ({ target }) => {
          target.result
            .transaction("background")
            .objectStore("background")
            .get("places").onsuccess = (event) => resolve(event.target.result);
        };
      }),
  );
  expect(JSON.stringify(stored)).not.toContain("ada@example.com");
});

test("isolates notification failures and saves each successful alert immediately", async ({
  page,
}) => {
  await stub(page, {
    weather: [
      weatherAlert("first", { effective: ago(HOUR).toISOString() }),
      weatherAlert("second", { effective: ago(2 * HOUR).toISOString() }),
      weatherAlert("third", { effective: ago(3 * HOUR).toISOString() }),
    ],
  });
  await page.goto("/setup.html");

  const result = await page.evaluate(async () => {
    const { checkPlaces } = await import("/assets/js/background.js");
    const { loadSeen, savePlaces } = await import("/assets/js/watch-db.js");
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([
        {
          id: "miami",
          name: "Test location",
          lat: 25.7617,
          lon: -80.1918,
          watch: { hazards: ["storm"], critical: true },
        },
      ]),
    );
    await savePlaces();

    const attempts = [];
    const seenBeforeAttempt = {};
    await checkPlaces({
      showNotification: async (_title, { tag }) => {
        const id = tag.split(":").at(-1);
        const seen = await loadSeen();
        attempts.push(id);
        seenBeforeAttempt[id] = {
          first: seen("miami", "urn:oid:first"),
          second: seen("miami", "urn:oid:second"),
        };
        if (id === "second") throw new Error("Notification could not be shown");
      },
    });

    const seen = await loadSeen();
    return {
      attempts,
      seenBeforeAttempt,
      finalSeen: {
        first: seen("miami", "urn:oid:first"),
        second: seen("miami", "urn:oid:second"),
        third: seen("miami", "urn:oid:third"),
      },
    };
  });

  expect(result.attempts).toEqual(["first", "second", "third"]);
  expect(result.seenBeforeAttempt.second).toEqual({
    first: 0,
    second: Infinity,
  });
  expect(result.seenBeforeAttempt.third).toEqual({
    first: 0,
    second: Infinity,
  });
  expect(result.finalSeen).toEqual({
    first: 0,
    second: Infinity,
    third: 0,
  });
});

test("says so when the browser does not support background alerts", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => delete globalThis.PeriodicSyncManager);
  await stub(page);
  await page.goto("/install.html");

  await expect(page.locator("#background-status")).toContainText(
    "Background alerts are not supported in this browser.",
  );
  await expect(page.locator("#background-status")).toContainText(
    "Load Home or manually refresh it",
  );
  await expect(page.locator("#background-toggle")).toBeHidden();
  await expect(page.locator("#background-panel")).toContainText(
    "iPhone and iPad, any browser — background alerts are unsupported.",
  );
  await attach(page, testInfo, "background-alerts-unsupported");

  await page.goto("/");
  await expect(page.locator("#background-status")).toContainText("not supported");
  await expect(page.locator("#background-status")).toContainText(
    "Load Home or manually refresh it",
  );
});

test("turns background alerts on and off", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["notifications"], { origin: baseURL });
  // The browser only allows this for installed apps, so the grant is stubbed.
  await page.addInitScript(() => {
    localStorage.setItem("5-mins.locations.v1", "[]");
    const tags = new Set();
    Object.assign(PeriodicSyncManager.prototype, {
      register: async (tag) => void tags.add(tag),
      unregister: async (tag) => void tags.delete(tag),
      getTags: async () => [...tags],
    });
    navigator.permissions.query = async () => ({ state: "granted" });
  });
  await stub(page);
  await page.goto("/install.html");

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await expect(page.locator("#background-status")).toContainText(
    "Off. Load Home or manually refresh it to discover new alerts.",
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#background-status")).toContainText("hours late");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});
