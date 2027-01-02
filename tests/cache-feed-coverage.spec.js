import { expect, test } from "@playwright/test";

test("alternating failures age only the coverage still retained", async ({ page }) => {
  await page.goto("/setup.html");
  await page.clock.install();
  const result = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "coverage", lat: 25, lon: -80 };
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const time = (days) => new Date(now + days * day).toISOString();
    const report = (source, id) => ({
      source, id, headline: id, severity: "Severe", hazard: "storm",
    });
    const a = "Feed A";
    const b = "Feed B";
    await saveAlerts(location, {
      alerts: [report(a, "old-a"), report(b, "old-b")], asOf: time(-6),
    }, [location]);
    await saveAlerts(location, {
      alerts: [report(a, "new-a")], asOf: time(-5), missing: [b],
    }, [location]);
    const first = loadSavedAlerts(location);
    await saveAlerts(location, {
      alerts: [report(b, "new-b")], asOf: time(0), missing: [a],
    }, [location]);
    return {
      first,
      second: loadSavedAlerts(location),
      oldest: time(-6),
      retained: time(-5),
      future: now + 2 * day,
    };
  });

  expect(result.first.asOf).toBe(result.oldest);
  expect(result.second.asOf).toBe(result.retained);
  expect(result.second.alerts.map(({ headline }) => headline).sort()).toEqual([
    "new-a", "new-b",
  ]);
  expect(result.second.missing).toEqual([]);
  await page.clock.setFixedTime(result.future);
  const stillAvailable = await page.evaluate(async () => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return loadSavedAlerts({ id: "coverage", lat: 25, lon: -80 });
  });
  expect(stillAvailable.asOf).toBe(result.retained);
});

test("empty responses and multiple failures keep their own coverage ages", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "empty", lat: 25, lon: -80 };
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const time = (days) => new Date(now + days * day).toISOString();
    const save = (days, missing) => saveAlerts(location, {
      alerts: [], asOf: time(days), missing,
    }, [location]);
    await save(-4, []);
    await save(-3, ["A"]);
    await save(-2, ["A", "B"]);
    const both = loadSavedAlerts(location);
    await save(-1, ["B"]);
    const switched = loadSavedAlerts(location);
    await save(0, []);
    return { both, switched, recovered: loadSavedAlerts(location),
      oldest: time(-4), bAge: time(-3), latest: time(0) };
  });
  expect(result.both.asOf).toBe(result.oldest);
  expect(result.switched.asOf).toBe(result.bAge);
  expect(result.recovered.asOf).toBe(result.latest);
  expect(result.recovered.alerts).toEqual([]);
});

test("migrates aggregate ages conservatively without inventing missing coverage", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "legacy", lat: 25, lon: -80 };
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const time = (hours) => new Date(now + hours * hour).toISOString();
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      legacy: {
        alerts: [], asOf: time(-4), missing: ["B"],
        lat: 25, lon: -80, radiusKm: null,
      },
    }));
    await saveAlerts(location, { alerts: [], asOf: time(-3), missing: ["A", "B"] }, [location]);
    const migrated = loadSavedAlerts(location);
    await saveAlerts(location, { alerts: [], asOf: time(-2), missing: ["B"] }, [location]);
    const refreshed = loadSavedAlerts(location);
    await saveAlerts(location, { alerts: [], asOf: time(-1), missing: ["A"] }, [location]);
    return { migrated, refreshed, switched: loadSavedAlerts(location),
      old: time(-4), newer: time(-2) };
  });
  expect(result.migrated.asOf).toBe(result.old);
  expect(result.migrated.missing).toEqual(["B"]);
  expect(result.refreshed.missing).toEqual(["B"]);
  expect(result.switched.asOf).toBe(result.newer);
  expect(result.switched.missing).toEqual([]);
});

test("expires only old feed coverage at the seven-day boundary", async ({ page }) => {
  const start = Date.UTC(2026, 0, 1);
  const day = 24 * 60 * 60 * 1000;
  await page.clock.install({ time: start });
  await page.goto("/setup.html");
  await page.clock.setFixedTime(start);
  await page.evaluate(async () => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const { mergeAlerts } = await import("/assets/js/merge.js");
    const location = { id: "expiry", lat: 25, lon: -80 };
    const report = (source) => ({
      source, id: source, headline: source, severity: "Severe",
      hazard: "storm", effective: new Date().toISOString(),
      position: { lat: 25, lon: -80 },
    });
    await saveAlerts(location, {
      alerts: mergeAlerts([report("A"), report("B")]), asOf: new Date().toISOString(),
    }, [location]);
    const empty = { ...location, id: "empty-expiry" };
    await saveAlerts(empty, { alerts: [], asOf: new Date().toISOString() }, [location, empty]);
  });
  await page.clock.setFixedTime(start + 6 * day);
  await page.evaluate(async () => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "expiry", lat: 25, lon: -80 };
    await saveAlerts(location, {
      alerts: [{ source: "B", id: "new-b", headline: "new-b", severity: "Severe" }],
      asOf: new Date().toISOString(), missing: ["A"],
    }, [location, { ...location, id: "empty-expiry" }]);
    const empty = { ...location, id: "empty-expiry" };
    await saveAlerts(empty, {
      alerts: [], asOf: new Date().toISOString(), missing: ["A"],
    }, [location, empty]);
  });
  const load = () => page.evaluate(async () => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return loadSavedAlerts({ id: "expiry", lat: 25, lon: -80 });
  });
  await page.clock.setFixedTime(start + 7 * day);
  const atBoundary = await load();
  expect(atBoundary.asOf).toBe(new Date(start).toISOString());
  expect(atBoundary.missing).toEqual([]);
  await page.clock.setFixedTime(start + 7 * day + 1);
  const expired = await load();
  expect(expired.asOf).toBe(new Date(start + 6 * day).toISOString());
  expect(expired.missing).toEqual(["A"]);
  expect(expired.alerts.map(({ headline }) => headline)).toEqual(["new-b"]);
  const emptyExpired = await page.evaluate(async () => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return loadSavedAlerts({ id: "empty-expiry", lat: 25, lon: -80 });
  });
  expect(emptyExpired).toEqual({
    alerts: [], asOf: new Date(start + 6 * day).toISOString(), missing: ["A"],
    feedCoverage: { "NOAA Space Weather Prediction Center": new Date(start + 6 * day).toISOString() },
    feedOrder: {},
    componentFeedVersions: {},
  });
  await page.evaluate(async () => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "expiry", lat: 25, lon: -80 };
    await saveAlerts(location, {
      alerts: [{ source: "B", id: "latest-b", headline: "latest-b", severity: "Severe" }],
      asOf: new Date().toISOString(), missing: ["A"],
    }, [location]);
  });
  const savedAgain = await load();
  expect(savedAgain.missing).toEqual(["A"]);
  expect(savedAgain.alerts.map(({ headline }) => headline)).toEqual(["latest-b"]);
  expect(savedAgain.asOf).toBe(new Date(start + 7 * day + 1).toISOString());
  await page.clock.setFixedTime(start + 14 * day + 2);
  expect(await load()).toBeNull();
});

test("retained missing components keep their version without claiming feed coverage", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "missing-version", lat: 25, lon: -80 };
    const now = Date.now();
    localStorage.setItem("5-mins.alerts.v1", JSON.stringify({
      [location.id]: {
        alerts: [{ id: "a", source: "A", severity: "Severe" }],
        asOf: now, coverageAsOf: now, missing: ["A"],
        feedCoverage: { A: now - 100 }, feedOrder: { A: 7 },
        lat: 25, lon: -80, radiusKm: null,
      },
    }));
    const before = loadSavedAlerts(location);
    await saveAlerts(location, { alerts: [], asOf: now, missing: ["A"] }, [location]);
    return { before, after: loadSavedAlerts(location), time: now - 100 };
  });
  for (const saved of [result.before, result.after]) {
    expect(saved.missing).toContain("A");
    expect(saved.feedCoverage.A).toBeUndefined();
    expect(saved.feedOrder.A).toBeUndefined();
    expect(saved.componentFeedVersions.A).toEqual({ time: result.time, order: 7 });
    expect(saved.alerts).toHaveLength(1);
  }
});

test("cross-tab saves retain newer per-feed snapshots and other locations", async ({ page, context }) => {
  const other = await context.newPage();
  await Promise.all([page.goto("/setup.html"), other.goto("/setup.html")]);
  const base = Date.now() - 10_000;
  const location = { id: "shared", lat: 25, lon: -80 };
  const extra = { id: "other", lat: 30, lon: -90 };
  const noaa = "NOAA Space Weather Prediction Center";
  const report = (source, headline) => ({
    id: headline, source, headline, severity: "Severe", hazard: "storm",
  });
  const save = (tab, loc, value, locations) => tab.evaluate(async ({ loc, value, locations }) => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    await saveAlerts(loc, value, locations);
  }, { loc, value, locations });
  await save(other, extra, { alerts: [], asOf: new Date(base).toISOString() }, [extra]);
  await save(other, location, {
    alerts: [report("A", "cancelled-a")],
    asOf: new Date(base + 1000).toISOString(),
    feedCoverage: { A: base + 500.8, [noaa]: base + 500.8 },
  }, [location, extra]);
  await save(page, location, {
    alerts: [report("A", "older-a"), report(noaa, "older-noaa"), report("B", "new-b")],
    asOf: new Date(base + 2000).toISOString(),
    feedCoverage: { A: base + 500.2, [noaa]: base + 500.2, B: base + 1500 },
  }, [location]);
  const result = await page.evaluate(async ({ location, extra }) => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return { shared: loadSavedAlerts(location), extra: loadSavedAlerts(extra) };
  }, { location, extra });
  expect(result.shared.alerts.map(({ headline }) => headline).sort()).toEqual([
    "cancelled-a", "new-b",
  ]);
  expect(result.shared.feedCoverage[noaa]).toBe(base + 500.8);
  expect(result.shared.feedCoverage.B).toBe(base + 1500);
  expect(result.extra).not.toBeNull();
  await other.close();
});

test("equal feed coverage uses the serialized save order as its tie-breaker", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { loadSavedAlerts, saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "equal-coverage", lat: 25, lon: -80 };
    const now = Date.now();
    const report = (headline) => ({
      source: "Feed A", id: headline, headline, severity: "Severe", hazard: "storm",
    });
    const save = (headline, coverage) => saveAlerts(location, {
      alerts: [report(headline)],
      asOf: now + 2,
      feedCoverage: { "Feed A": coverage },
    }, [location]);

    await save("first response", now);
    await save("equal-time response", now);
    const equal = loadSavedAlerts(location);
    await save("older response", now - 1);
    const afterOlder = loadSavedAlerts(location);
    await saveAlerts(location, {
      alerts: [], asOf: now + 3, feedCoverage: { "Feed A": now },
    }, [location]);
    return { equal, afterOlder, afterEmpty: loadSavedAlerts(location) };
  });

  expect(result.equal.alerts.map(({ headline }) => headline)).toEqual(["equal-time response"]);
  expect(result.afterOlder.alerts.map(({ headline }) => headline)).toEqual(["equal-time response"]);
  expect(result.afterOlder.feedCoverage["Feed A"]).toBe(result.equal.feedCoverage["Feed A"]);
  expect(result.afterEmpty.alerts).toEqual([]);
});

test("equal-time cross-tab completions survive reversed saves and preserve empty responses", async ({ page, context }) => {
  const other = await context.newPage();
  await Promise.all([page.goto("/setup.html"), other.goto("/setup.html")]);
  const allocate = (tab) => tab.evaluate(async () => {
    const { nextCoverageOrder } = await import("/assets/js/watch-db.js");
    return nextCoverageOrder();
  });
  const first = await allocate(page);
  const second = await allocate(other);
  expect(second).toBeGreaterThan(first);
  const coverage = Date.now();
  const location = { id: "ordered-coverage", lat: 25, lon: -80 };
  const save = (tab, order, headline, time = coverage) =>
    tab.evaluate(async ({ location, order, headline, time, coverage }) => {
      const { saveAlerts } = await import("/assets/js/alert-cache.js");
      await saveAlerts(location, {
        alerts: headline === null ? [] : [{
          source: "Feed A", id: headline, headline, severity: "Severe", hazard: "storm",
        }],
        asOf: coverage,
        feedCoverage: { "Feed A": time },
        feedOrder: { "Feed A": order },
      }, [location]);
    }, { location, order, headline, time, coverage });
  const load = () => page.evaluate(async (location) => {
    const { loadSavedAlerts } = await import("/assets/js/alert-cache.js");
    return loadSavedAlerts(location);
  }, location);

  await save(other, second, "later completion");
  await save(page, first, "delayed earlier completion");
  expect((await load()).alerts.map(({ headline }) => headline)).toEqual(["later completion"]);

  const third = await allocate(other);
  await save(other, third, null);
  await page.evaluate(async ({ location, coverage }) => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    await saveAlerts(location, {
      alerts: [], asOf: coverage, missing: ["Feed A"],
    }, [location]);
  }, { location, coverage });
  await save(page, second, "must not resurrect");
  expect((await load()).alerts).toEqual([]);

  const fourth = await allocate(page);
  await save(page, fourth, "older wall time", coverage - 1);
  const cached = await load();
  expect(cached.alerts).toEqual([]);
  expect(cached.feedCoverage["Feed A"]).toBe(coverage);
  expect(cached.feedOrder["Feed A"]).toBe(third);
  await other.close();
});
