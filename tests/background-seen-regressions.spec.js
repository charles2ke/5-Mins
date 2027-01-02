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
    const now = Date.now();
    const alert = (id, severity) => ({
      ids: [`urn:oid:${id}`],
      severity,
      hazard: "storm",
      area: "Miami-Dade",
      effective: new Date(now).toISOString(),
      expires: new Date(now + 60 * 60 * 1000).toISOString(),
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

test("delivers a fresh alert when persisting an already-seen alert fails", async ({
  page,
}) => {
  await stub(page, {
    weather: [
      weatherAlert("already-seen"),
      weatherAlert("fresh", { event: "Tornado Warning", severity: "Severe" }),
    ],
  });
  await page.goto("/setup.html");

  const result = await page.evaluate(async () => {
    const { savePlaces, markSeen, loadSeen } = await import("/assets/js/watch-db.js");
    const { checkPlaces } = await import("/assets/js/background.js");
    localStorage.setItem("5-mins.locations.v1", JSON.stringify([{
      id: "miami", name: "Miami home", lat: 25.7617, lon: -80.1918,
      watch: { hazards: ["storm"] },
    }]));
    await savePlaces();
    const seenAt = Date.now() - 10_000;
    await markSeen([["miami", "urn:oid:already-seen", 0]], seenAt);

    const originalPut = IDBObjectStore.prototype.put;
    let failures = 0;
    IDBObjectStore.prototype.put = function (value, key) {
      if (
        key === "seen" &&
        failures === 0 &&
        value.get("miami|urn:oid:already-seen")?.at > seenAt &&
        !value.has("miami|urn:oid:fresh")
      ) {
        failures += 1;
        throw new Error("storage unavailable");
      }
      return originalPut.call(this, value, key);
    };
    const notifications = [];
    try {
      await checkPlaces({
        showNotification: async (title) => notifications.push(title),
      });
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    return {
      failures,
      notifications,
      freshRank: (await loadSeen())("miami", "urn:oid:fresh"),
    };
  });

  expect(result).toEqual({
    failures: 1,
    notifications: ["Severe: Tornado Warning — Miami home"],
    freshRank: 1,
  });
});

test("notifies when a seen warning becomes active again after an extension expires", async ({
  page,
}) => {
  const start = Date.now();
  const hour = 60 * 60 * 1000;
  const makeExtension = (sentAt, expiresAt) =>
    weatherAlert("reactivated-extension", {
      sent: sentAt === null ? null : new Date(sentAt).toISOString(),
      effective: new Date(start).toISOString(),
      expires: new Date(expiresAt).toISOString(),
    });
  const feeds = await stub(page, {
    weather: [makeExtension(null, start + 3 * hour)],
  });
  await page.goto("/setup.html");

  const firstAttempts = await page.evaluate(async ({ start, hour }) => {
    const originalNow = Date.now;
    let now = start;
    Date.now = () => now;
    try {
      localStorage.setItem(
        "5-mins.locations.v1",
        JSON.stringify([{
          id: "miami",
          name: "Miami home",
          lat: 25.7617,
          lon: -80.1918,
          watch: { hazards: ["storm"] },
        }]),
      );
      const { savePlaces } = await import("/assets/js/watch-db.js");
      const { checkPlaces, markAlertsSeen } = await import("/assets/js/background.js");
      await savePlaces();

      const place = { id: "miami", watch: { hazards: ["storm"] } };
      await markAlertsSeen(place, [{
        ids: ["urn:oid:reactivated-extension"],
        severity: "Extreme",
        hazard: "storm",
        effective: new Date(start).toISOString(),
        expires: new Date(start + hour).toISOString(),
      }]);

      now = start + hour / 2;
      const notifications = [];
      await checkPlaces({
        showNotification: async (title) => notifications.push(title),
      });
      return notifications;
    } finally {
      Date.now = originalNow;
    }
  }, { start, hour });

  const continuityAttempts = await page.evaluate(async ({ start, hour }) => {
    const originalNow = Date.now;
    Date.now = () => start + 2 * hour;
    try {
      const { checkPlaces } = await import("/assets/js/background.js");
      const notifications = [];
      await checkPlaces({
        showNotification: async (title) => notifications.push(title),
      });
      return notifications;
    } finally {
      Date.now = originalNow;
    }
  }, { start, hour });

  feeds.weather = [makeExtension(start + 4 * hour, start + 5 * hour)];
  const resumedAttempts = await page.evaluate(async ({ start, hour }) => {
    const originalNow = Date.now;
    Date.now = () => start + 4 * hour;
    try {
      const { checkPlaces } = await import("/assets/js/background.js");
      const notifications = [];
      await checkPlaces({
        showNotification: async (title) => notifications.push(title),
      });
      return notifications;
    } finally {
      Date.now = originalNow;
    }
  }, { start, hour });

  expect(firstAttempts).toEqual([]);
  expect(continuityAttempts).toEqual([]);
  expect(resumedAttempts).toEqual([
    "Extreme: Hurricane Warning — Miami home",
  ]);
});

test("notifies when a new same-severity ID references an expired warning", async ({
  page,
}) => {
  const start = Date.now();
  const hour = 60 * 60 * 1000;
  await stub(page, {
    weather: [weatherAlert("new-id", {
      sent: new Date(start + 2 * hour).toISOString(),
      effective: new Date(start + 2 * hour).toISOString(),
      expires: new Date(start + 3 * hour).toISOString(),
      references: [{ identifier: "urn:oid:old-id" }],
    })],
  });
  await page.goto("/setup.html");

  const attempts = await page.evaluate(async ({ start, hour }) => {
    const originalNow = Date.now;
    let now = start;
    Date.now = () => now;
    try {
      localStorage.setItem(
        "5-mins.locations.v1",
        JSON.stringify([{
          id: "miami",
          name: "Miami home",
          lat: 25.7617,
          lon: -80.1918,
          watch: { hazards: ["storm"] },
        }]),
      );
      const { savePlaces } = await import("/assets/js/watch-db.js");
      const { checkPlaces, markAlertsSeen } = await import("/assets/js/background.js");
      await savePlaces();
      await markAlertsSeen(
        { id: "miami", watch: { hazards: ["storm"] } },
        [{
          ids: ["urn:oid:old-id"],
          severity: "Extreme",
          hazard: "storm",
          expires: new Date(start + hour).toISOString(),
          updated: new Date(start).toISOString(),
        }],
      );

      now = start + 2 * hour;
      const notifications = [];
      await checkPlaces({
        showNotification: async (title) => notifications.push(title),
      });
      return notifications;
    } finally {
      Date.now = originalNow;
    }
  }, { start, hour });

  expect(attempts).toEqual([
    "Extreme: Hurricane Warning — Miami home",
  ]);
});

test("resets the seen severity for a new period and retains open-ended periods", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    let now = start;
    Date.now = () => now;
    try {
      const { loadSeen, markSeen } = await import("/assets/js/watch-db.js");
      const readRank = async (id, updatedAt) =>
        (await loadSeen())("miami", id, new Date(updatedAt).toISOString());

      await markSeen([["miami", "period", 0, start + 60 * 60 * 1000, start]]);
      now = start + 2 * 60 * 60 * 1000;
      await markSeen([["miami", "period", 2, start + 3 * 60 * 60 * 1000, now]]);
      const newPeriodRank = await readRank("period", now);
      now += 10 * 60 * 1000;
      await markSeen([["miami", "period", 1, start + 3 * 60 * 60 * 1000, now]]);
      const escalatedRank = await readRank("period", now);

      await markSeen([["miami", "open-period", 0, start + 60 * 60 * 1000, start]]);
      now = start + 2 * 60 * 60 * 1000;
      await markSeen([["miami", "open-period", 2, Number.POSITIVE_INFINITY, now]]);
      const openPeriodRank = await readRank("open-period", now);
      now += 2 * 24 * 60 * 60 * 1000;
      const stillOpenRank = await readRank("open-period", now);
      return { newPeriodRank, escalatedRank, openPeriodRank, stillOpenRank };
    } finally {
      Date.now = originalNow;
    }
  });

  expect(result).toEqual({
    newPeriodRank: 2,
    escalatedRank: 1,
    openPeriodRank: 2,
    stillOpenRank: 2,
  });
});

test("ignores stale prior-period seen writes before a new-period escalation", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const originalNow = Date.now;
    const start = originalNow();
    let now = start;
    Date.now = () => now;
    try {
      const { loadSeen, markSeen } = await import("/assets/js/watch-db.js");
      const endOfOldPeriod = start + 60 * 60 * 1000;
      const endOfNewPeriod = start + 3 * 60 * 60 * 1000;
      await markSeen([["miami", "stale-period", 0, endOfOldPeriod, start]]);
      now = start + 2 * 60 * 60 * 1000;
      await markSeen([["miami", "stale-period", 2, endOfNewPeriod, now]]);
      await markSeen([["miami", "stale-period", 0, endOfOldPeriod]]);
      const rankAfterStaleWrite = (await loadSeen())(
        "miami",
        "stale-period",
        new Date(now).toISOString(),
      );

      now += 10 * 60 * 1000;
      await markSeen([["miami", "stale-period", 1, endOfNewPeriod, now]]);
      const rankAfterEscalation = (await loadSeen())(
        "miami",
        "stale-period",
        new Date(now).toISOString(),
      );
      return { rankAfterStaleWrite, rankAfterEscalation };
    } finally {
      Date.now = originalNow;
    }
  });

  expect(result).toEqual({ rankAfterStaleWrite: 2, rankAfterEscalation: 1 });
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
