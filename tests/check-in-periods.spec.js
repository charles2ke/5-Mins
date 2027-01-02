import { expect, test } from "@playwright/test";
import { activeAlerts, ago, HOUR, MINUTE, miami, seed, stub, weatherAlert } from "./alerting-helpers.js";

test("a watch-change signal cannot let stale live or superseded cache replace feed state", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY, normaliseWatch } = await import("/assets/js/store.js");
    const now = Date.now();
    const watch = normaliseWatch({ hazards: ["storm"] });
    const place = {
      id: "miami", name: "Miami", lat: 25, lon: -80, watch,
      alertIds: ["newer"], alertValidity: { newer: now + 100000 },
      alertsAsOf: now, alertWatchChange: "change",
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: new Date(now).toISOString() }],
    };
    const change = {
      token: "change", watch, lat: place.lat, lon: place.lon, alertsAsOf: now,
    };
    const snapshot = {
      groups: [{ ids: ["newer", "stale"], until: now + 1000 }],
      asOf: now - 1000, partial: false, alertIdsAtStart: ["newer"],
      watchChange: change,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const live = await reconcileCheckInAlerts("miami", snapshot);
    const superseded = await reconcileCheckInAlerts("miami", {
      ...snapshot, cached: true, watchChange: { ...change, alertsAsOf: now - 1 },
    });
    const wrongWatch = await reconcileCheckInAlerts("miami", {
      ...snapshot, cached: true,
      watchChange: { ...change, watch: normaliseWatch({ hazards: ["flood"] }) },
    });
    const cached = await reconcileCheckInAlerts("miami", { ...snapshot, cached: true });
    return { live, superseded, wrongWatch, cached, now };
  });
  for (const key of ["live", "superseded", "wrongWatch"]) {
    expect(result[key].alertIds).toEqual(["newer"]);
    expect(result[key].alertValidity.newer).toBe(result.now + 100000);
    expect(result[key].alertsAsOf).toBe(result.now);
    expect(result[key].people[0].safeAt).not.toBeNull();
    expect(result[key].alertWatchChange).toBe("change");
  }
  expect(result.cached.alertIds).toEqual(expect.arrayContaining(["newer", "stale"]));
  expect(result.cached.alertValidity.newer).toBe(result.now + 100000);
  expect(result.cached.alertsAsOf).toBe(result.now);
});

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

test("a delayed refresh reconciles the newer cached per-feed warning", async ({ page, context }) => {
  await stub(page, {
    weather: [weatherAlert("shared", { expires: ago(-HOUR).toISOString() })],
  });
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  let started;
  const waiting = new Promise((resolve) => { started = resolve; });
  await page.route("https://www.gdacs.org/**", async (route) => {
    started();
    await delayed;
    await route.fulfill({ json: { features: [] } });
  });
  await seed(page, [{
    ...miami, alertIds: ["urn:oid:shared"],
    people: [{ ...miami.people[0], safeAt: ago(HOUR).toISOString() }],
  }]);
  const other = await context.newPage();
  await other.goto("/setup.html");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waiting;
  const expected = await other.evaluate(async (location) => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const { reconcileCheckInAlerts } = await import("/assets/js/store.js");
    const now = Date.now() + 1000;
    const until = now + 6 * 60 * 60 * 1000;
    const id = "urn:oid:shared";
    await saveAlerts(location, {
      alerts: [{
        id, ids: [id], source: "US National Weather Service", severity: "Extreme",
        hazard: "storm", expires: new Date(until).toISOString(),
      }],
      asOf: now,
      feedCoverage: { "US National Weather Service": now },
      feedOrder: { "US National Weather Service": 999999 },
    }, [location]);
    await reconcileCheckInAlerts(location.id, {
      groups: [{ ids: [id], until }], asOf: now, partial: false, alertIdsAtStart: [id],
    });
    return until;
  }, miami);
  release();
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0].alertValidity["urn:oid:shared"],
  )).toBe(expected);
  await other.close();
});

test("per-feed ordering accepts an independent newer warning without shortening another", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY } = await import("/assets/js/store.js");
    const now = Date.now();
    const id = "ordered";
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{
      id, name: "Ordered", lat: 25, lon: -80, alertIds: [],
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com" }],
    }]));
    const version = (time, order) => ({ time, order });
    await reconcileCheckInAlerts(id, {
      groups: [{ ids: ["a"], until: now + 100000, sources: ["A"] }],
      asOf: now, partial: false, alertIdsAtStart: [],
      feedVersions: { A: version(now, 2), B: version(now, 2) },
    });
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    saved[0].people[0].safeAt = new Date(now).toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    return reconcileCheckInAlerts(id, {
      groups: [
        { ids: ["a"], until: now + 1000, sources: ["A"] },
        { ids: ["b"], until: now + 200000, sources: ["B"] },
      ],
      asOf: now, partial: false, alertIdsAtStart: ["a"],
      feedVersions: { A: version(now, 1), B: version(now + 1, 3) },
    });
  });
  expect(result.alertIds.sort()).toEqual(["a", "b"]);
  expect(result.alertValidity.a).toBeLessThan(result.alertValidity.b);
  expect(result.alertValidity.b - result.alertValidity.a).toBe(100000);
  expect(result.people[0].safeAt).toBeNull();
});

test("legacy warning IDs retire only after complete current feed coverage", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY } = await import("/assets/js/store.js");
    const now = Date.now();
    const place = {
      id: "legacy-feeds", name: "Legacy feeds", lat: 25, lon: -80,
      alertIds: ["legacy"], alertsAsOf: now - 1000,
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: new Date(now).toISOString() }],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const partial = await reconcileCheckInAlerts(place.id, {
      groups: [], partial: true, asOf: now, alertIdsAtStart: ["legacy"],
      feedVersions: { A: { time: now, order: 2 } },
    });
    const stale = await reconcileCheckInAlerts(place.id, {
      groups: [], partial: false, asOf: now, alertIdsAtStart: ["legacy"],
      feedVersions: {
        A: { time: now, order: 1 },
        B: { time: now + 1000, order: 1 },
      },
    });
    const current = await reconcileCheckInAlerts(place.id, {
      groups: [], partial: false, asOf: now + 2000, alertIdsAtStart: ["legacy"],
      feedVersions: {
        A: { time: now + 2000, order: 1 },
        B: { time: now + 2000, order: 2 },
      },
    });
    return {
      partial: partial.alertIds,
      stale: stale.alertIds,
      current: current.alertIds,
    };
  });
  expect(result.partial).toEqual(["legacy"]);
  expect(result.stale).toEqual(["legacy"]);
  expect(result.current).toEqual([]);
});

test("merged retirement never removes newer shared null or finite validity", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY } = await import("/assets/js/store.js");
    const now = Date.now();
    const id = "retirement";
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{
      id, name: "Retirement", lat: 25, lon: -80, alertIds: [],
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com" }],
    }]));
    const snapshot = (order, until) => ({
      groups: [{ ids: ["a", "b"], until, sources: ["A", "B"] }],
      asOf: now, partial: false, alertIdsAtStart: ["a", "b"],
      feedVersions: { A: { time: now, order }, B: { time: now, order } },
    });
    await reconcileCheckInAlerts(id, snapshot(1, null));
    await reconcileCheckInAlerts(id, snapshot(2, null));
    const older = {
      asOf: now, feedVersions: snapshot(1, null).feedVersions,
      retireGroups: [{ ids: ["a", "b"], expectedUntil: null }],
    };
    const sharedOpen = await reconcileCheckInAlerts(id, older);
    await reconcileCheckInAlerts(id, snapshot(3, now + 100000));
    const sharedFinite = await reconcileCheckInAlerts(id, {
      ...older, retireGroups: [{ ids: ["a", "b"], expectedUntil: now + 50000 }],
    });
    return { sharedOpen, sharedFinite };
  });
  expect(result.sharedOpen.alertIds).toEqual(["a", "b"]);
  expect(result.sharedFinite.alertIds).toEqual(["a", "b"]);
  expect(result.sharedFinite.alertValidity.a).toEqual(expect.any(Number));
});

test("uncovered cached groups add unseen warnings without changing known validity", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY } = await import("/assets/js/store.js");
    const now = Date.now();
    const place = {
      id: "partial", name: "Partial", lat: 25, lon: -80,
      alertIds: ["known"], alertValidity: { known: now + 100000 }, alertsAsOf: now,
      alertFeedVersions: { B: { time: now, order: 2 } },
      alertIdVersions: {},
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com", safeAt: new Date(now).toISOString() }],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const candidate = {
      groups: [{ ids: ["stale"], sources: ["A", "B"], until: now + 50000 }],
      partial: true, asOf: now, alertIdsAtStart: ["known"],
      feedVersions: { B: { time: now, order: 1 } }, cached: true,
    };
    const older = await reconcileCheckInAlerts("partial", candidate);
    const live = await reconcileCheckInAlerts("partial", {
      ...candidate, cached: false, feedVersions: { B: { time: now, order: 2 } },
    });
    const saved = await reconcileCheckInAlerts("partial", {
      groups: [
        { ids: ["known"], sources: ["A"], until: now + 1000 },
        { ids: ["new"], sources: ["A"], until: now + 50000 },
      ],
      partial: true, asOf: now, alertIdsAtStart: ["known"],
      cached: true,
      feedVersions: { B: { time: now, order: 2 } },
    });
    return { saved, older, live, expected: now + 100000 };
  });
  expect(result.older.alertIds).toEqual(["known"]);
  expect(result.live.alertIds).toEqual(["known"]);
  expect(result.saved.alertIds.sort()).toEqual(["known", "new"]);
  expect(result.saved.alertValidity.known).toBe(result.expected);
  expect(result.saved.people[0].safeAt).toBeNull();
});

test("watch changes do not replace a newer equal-time feed version", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { reconcileCheckInAlerts, STORAGE_KEY, loadLocations } = await import("/assets/js/store.js");
    const now = Date.now();
    const place = {
      id: "watch-order", name: "Watch order", lat: 25, lon: -80,
      alertIds: ["a"], alertValidity: { a: now + 100000 }, alertsAsOf: now,
      alertFeedVersions: { A: { time: now, order: 2 } },
      alertIdVersions: { a: { A: { time: now, order: 2 } } },
      alertWatchChange: "change",
      people: [{ id: "ada", name: "Ada", contact: "ada@example.com" }],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify([place]));
    const stored = loadLocations()[0];
    return {
      expected: now + 100000,
      result: await reconcileCheckInAlerts(place.id, {
        groups: [{ ids: ["a"], until: now + 1000, sources: ["A"] }],
        partial: false, asOf: now, alertIdsAtStart: ["a"],
        feedVersions: { A: { time: now, order: 1 } },
        watchChange: { token: "change", watch: stored.watch, lat: place.lat, lon: place.lon, alertsAsOf: now },
      }),
    };
  });
  expect(result.result.alertValidity.a).toBe(result.expected);
  expect(result.result.alertWatchChange).toBe("change");
});
