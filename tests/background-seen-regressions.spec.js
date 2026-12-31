import { expect, test } from "@playwright/test";
import { stub, weatherAlert } from "./alerting-helpers.js";

test.use({ channel: "chromium" });

test("repeated visibility checks do not rewrite already-recorded seen alerts", async ({
  page,
}) => {
  await page.goto("/setup.html");

  const timestamps = await page.evaluate(async () => {
    const { markAlertsSeen } = await import("/assets/js/background.js");
    const alert = {
      ids: ["urn:oid:visible"],
      severity: "Extreme",
      hazard: "storm",
      area: "Miami-Dade",
      effective: new Date().toISOString(),
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    const place = { id: "miami", watch: { hazards: ["storm"] } };
    const readTimestamp = () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("seen");
          get.onsuccess = () => {
            db.close();
            resolve(get.result.get("miami|urn:oid:visible").at);
          };
          get.onerror = () => reject(get.error);
        };
      });

    await markAlertsSeen(place, [alert]);
    const first = await readTimestamp();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await markAlertsSeen(place, [alert]);
    return [first, await readTimestamp()];
  });

  expect(timestamps[1]).toBe(timestamps[0]);
});

test("deduplicates in-flight seen writes without losing a more urgent rank", async ({
  page,
}) => {
  await page.goto("/setup.html");

  const result = await page.evaluate(async () => {
    const { markAlertsSeen } = await import("/assets/js/background.js");
    const originalPut = IDBObjectStore.prototype.put;
    let seenWrites = 0;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === "seen") seenWrites += 1;
      return originalPut.call(this, value, key);
    };
    const alert = (id, severity) => ({
      ids: [`urn:oid:${id}`],
      severity,
      hazard: "storm",
      area: "Miami-Dade",
      effective: new Date().toISOString(),
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    const place = { id: "miami", watch: { hazards: ["storm"] } };
    const readRanks = () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("seen");
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      });

    try {
      await Promise.all([
        markAlertsSeen(place, [alert("duplicate", "Severe")]),
        markAlertsSeen(place, [alert("duplicate", "Severe")]),
      ]);
      await Promise.all([
        markAlertsSeen(place, [alert("escalated", "Severe")]),
        markAlertsSeen(place, [alert("escalated", "Severe")]),
        markAlertsSeen(place, [alert("escalated", "Extreme")]),
      ]);
      const seen = await readRanks();
      return {
        seenWrites,
        escalatedRank: seen.get("miami|urn:oid:escalated").rank,
      };
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
  });

  expect(result).toEqual({ seenWrites: 3, escalatedRank: 0 });
});

test("retrying a periodic refresh preserves a failed severity escalation", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const rank = await page.evaluate(async () => {
    const { markAlertsSeen } = await import("/assets/js/background.js");
    const originalNow = Date.now;
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const originalPut = IDBObjectStore.prototype.put;
    let now = originalNow();
    let timer;
    let fail = false;
    Date.now = () => now;
    globalThis.setTimeout = (callback) => { timer = callback; return 1; };
    globalThis.clearTimeout = () => {};
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === "seen" && fail) throw new Error("storage unavailable");
      return originalPut.call(this, value, key);
    };
    const place = { id: "miami", watch: { hazards: ["storm"] } };
    const alert = {
      ids: ["urn:oid:refresh"],
      severity: "Severe",
      hazard: "storm",
      effective: new Date(now).toISOString(),
      expires: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    };
    try {
      await markAlertsSeen(place, [alert]);
      now += 7 * 24 * 60 * 60 * 1000;
      fail = true;
      await markAlertsSeen(place, [{ ...alert, severity: "Extreme" }]).catch(() => {});
      fail = false;
      timer();
      await markAlertsSeen(place, [{ ...alert, severity: "Extreme" }]);
      const { loadSeen } = await import("/assets/js/watch-db.js");
      return (await loadSeen())("miami", "urn:oid:refresh");
    } finally {
      Date.now = originalNow;
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      IDBObjectStore.prototype.put = originalPut;
    }
  });
  expect(rank).toBe(0);
});

test("does not notify an alert marked seen while feed requests are pending", async ({
  page,
}) => {
  const feeds = await stub(page, {
    weather: [weatherAlert("viewed-during-fetch")],
  });
  let releaseWeather;
  let weatherPendingResolve;
  const weatherPending = new Promise((resolve) => {
    weatherPendingResolve = resolve;
  });
  await page.route("https://api.weather.gov/**", async (route) => {
    weatherPendingResolve();
    await new Promise((resolve) => {
      releaseWeather = resolve;
    });
    await route.fulfill({ json: { features: feeds.weather } });
  });

  await page.goto("/setup.html");
  await page.evaluate(async () => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([
        {
          id: "miami",
          name: "Miami home",
          lat: 25.7617,
          lon: -80.1918,
          watch: { hazards: ["storm"] },
        },
      ]),
    );
    const { savePlaces, markSeen } = await import("/assets/js/watch-db.js");
    const { checkPlaces } = await import("/assets/js/background.js");
    await savePlaces();
    globalThis.notificationAttemptsForTest = [];
    globalThis.backgroundCheckForTest = checkPlaces({
      showNotification: async (...args) =>
        globalThis.notificationAttemptsForTest.push(args),
    });
    globalThis.markViewedAlertForTest = () =>
      markSeen([["miami", "urn:oid:viewed-during-fetch", 0]]);
  });

  await weatherPending;
  await page.evaluate(() => globalThis.markViewedAlertForTest());
  releaseWeather();
  await page.evaluate(() => globalThis.backgroundCheckForTest);

  expect(await page.evaluate(() => notificationAttemptsForTest)).toEqual([]);
});

for (const [description, change] of [
  ["removed", null],
  ["latitude changed", { lat: 26 }],
  ["longitude changed", { lon: -81 }],
  ["radius changed", { watch: { hazards: ["storm"], radiusKm: 50 } }],
  ["severity changed", { watch: { hazards: ["storm"], minSeverity: "Extreme" } }],
  ["hazards changed", { watch: { hazards: ["flood"] } }],
  ["critical setting changed", { watch: { hazards: ["storm"], critical: true } }],
]) {
  test(`does not notify when the watch is ${description} during a fetch`, async ({
    page,
  }) => {
    const feeds = await stub(page, { weather: [weatherAlert("watch-change")] });
    let releaseWeather;
    let weatherPendingResolve;
    const weatherPending = new Promise((resolve) => {
      weatherPendingResolve = resolve;
    });
    await page.route("https://api.weather.gov/**", async (route) => {
      weatherPendingResolve();
      await new Promise((resolve) => { releaseWeather = resolve; });
      await route.fulfill({ json: { features: feeds.weather } });
    });

    await page.goto("/setup.html");
    await page.evaluate(async () => {
      const { savePlaces } = await import("/assets/js/watch-db.js");
      const { checkPlaces } = await import("/assets/js/background.js");
      localStorage.setItem("5-mins.locations.v1", JSON.stringify([{
        id: "miami", name: "Miami home", lat: 25.7617, lon: -80.1918,
        watch: { hazards: ["storm"] },
      }]));
      await savePlaces();
      globalThis.notificationAttemptsForTest = [];
      globalThis.backgroundCheckForTest = checkPlaces({
        showNotification: async (...args) => notificationAttemptsForTest.push(args),
      });
    });
    await weatherPending;
    await page.evaluate(async (change) => {
      const key = "5-mins.locations.v1";
      const [place] = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify(change ? [{ ...place, ...change }] : []));
      await (await import("/assets/js/watch-db.js")).savePlaces();
    }, change);
    releaseWeather();
    await page.evaluate(() => backgroundCheckForTest);
    expect(await page.evaluate(async () => ({
      attempts: notificationAttemptsForTest.length,
      rank: (await (await import("/assets/js/watch-db.js")).loadSeen())(
        "miami", "urn:oid:watch-change",
      ),
    }))).toEqual({ attempts: 0, rank: Infinity });
  });
}

test("rechecks the saved watch before each notification", async ({ page }) => {
  await stub(page, { weather: [weatherAlert("first"), weatherAlert("second")] });
  await page.goto("/setup.html");
  const attempts = await page.evaluate(async () => {
    const { savePlaces } = await import("/assets/js/watch-db.js");
    const { checkPlaces } = await import("/assets/js/background.js");
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([{
      id: "miami", name: "Miami home", lat: 25.7617, lon: -80.1918,
      watch: { hazards: ["storm"] },
    }]));
    await savePlaces();
    const attempts = [];
    await checkPlaces({
      showNotification: async (title) => {
        attempts.push(title);
        localStorage.setItem("5-mins.locations.v1", "[]");
        await savePlaces();
      },
    });
    return attempts;
  });
  expect(attempts).toHaveLength(1);
});
