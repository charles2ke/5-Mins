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
    saveAlerts(location, {
      alerts: [report(a, "old-a"), report(b, "old-b")], asOf: time(-6),
    }, [location]);
    saveAlerts(location, {
      alerts: [report(a, "new-a")], asOf: time(-5), missing: [b],
    }, [location]);
    const first = loadSavedAlerts(location);
    saveAlerts(location, {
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
    save(-4, []);
    save(-3, ["A"]);
    save(-2, ["A", "B"]);
    const both = loadSavedAlerts(location);
    save(-1, ["B"]);
    const switched = loadSavedAlerts(location);
    save(0, []);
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
    saveAlerts(location, { alerts: [], asOf: time(-3), missing: ["A", "B"] }, [location]);
    const migrated = loadSavedAlerts(location);
    saveAlerts(location, { alerts: [], asOf: time(-2), missing: ["B"] }, [location]);
    const refreshed = loadSavedAlerts(location);
    saveAlerts(location, { alerts: [], asOf: time(-1), missing: ["A"] }, [location]);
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
    saveAlerts(location, {
      alerts: mergeAlerts([report("A"), report("B")]), asOf: new Date().toISOString(),
    }, [location]);
    const empty = { ...location, id: "empty-expiry" };
    saveAlerts(empty, { alerts: [], asOf: new Date().toISOString() }, [location, empty]);
  });
  await page.clock.setFixedTime(start + 6 * day);
  await page.evaluate(async () => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "expiry", lat: 25, lon: -80 };
    saveAlerts(location, {
      alerts: [{ source: "B", id: "new-b", headline: "new-b", severity: "Severe" }],
      asOf: new Date().toISOString(), missing: ["A"],
    }, [location, { ...location, id: "empty-expiry" }]);
    const empty = { ...location, id: "empty-expiry" };
    saveAlerts(empty, {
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
  });
  await page.evaluate(async () => {
    const { saveAlerts } = await import("/assets/js/alert-cache.js");
    const location = { id: "expiry", lat: 25, lon: -80 };
    saveAlerts(location, {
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
