import { expect, test } from "@playwright/test";
import { miami, seed, stub, weatherAlert } from "./alerting-helpers.js";

for (const dbName of ["5-mins", "5-mins-alert-cache-lock"]) {
  test(`home recovers from a stalled ${dbName} open without a late write`, async ({
    page,
  }, testInfo) => {
    await seed(page, [{
      ...miami,
      people: [{ ...miami.people[0], safeAt: "2026-01-01T00:00:00.000Z" }],
    }]);
    await stub(page, { weather: [weatherAlert("new-alert")] });
    await page.addInitScript((blockedName) => {
      const open = indexedDB.open.bind(indexedDB);
      const pending = [];
      indexedDB.open = (name, ...args) => {
        if (name !== blockedName) return open(name, ...args);
        const request = {};
        pending.push(request);
        return request;
      };
      globalThis.releaseBlockedOpens = () => {
        for (const request of pending) {
          request.result = { close() {} };
          request.onsuccess();
        }
      };
    }, dbName);
    await page.goto("/");
    await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1, { timeout: 12000 });
    await expect(page.getByRole("button", { name: /refresh/i })).toBeEnabled();
    if (dbName === "5-mins") {
      await expect(page.getByText("safety statuses are unavailable", { exact: false })).toBeVisible();
      await expect(page.locator("[data-person-safety]")).toBeHidden();
      await expect(page.getByRole("button", { name: "I'm safe: Ada Lovelace" })).toHaveCount(0);
      await testInfo.attach("storage-timeout", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    }
    const before = await page.evaluate(() => ({
      locations: localStorage.getItem("5-mins.locations.v1"),
      cache: localStorage.getItem("5-mins.alerts.v1"),
    }));
    await page.evaluate(() => globalThis.releaseBlockedOpens());
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => ({
      locations: localStorage.getItem("5-mins.locations.v1"),
      cache: localStorage.getItem("5-mins.alerts.v1"),
    }))).toEqual(before);
  });
}

test("a stalled check-in save leaves the button usable and does not write later", async ({ page }) => {
  await seed(page, [{ ...miami, alertIds: ["urn:oid:known"] }]);
  await stub(page, { weather: [weatherAlert("known")] });
  await page.goto("/");
  await expect(page.locator("[data-alerts] [data-alert]")).toHaveCount(1);
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB);
    const pending = [];
    indexedDB.open = (name, ...args) => {
      if (name !== "5-mins") return open(name, ...args);
      const request = {};
      pending.push(request);
      return request;
    };
    globalThis.releaseBlockedOpens = () => {
      for (const request of pending) {
        request.result = { close() {} };
        request.onsuccess();
      }
    };
  });
  await page.getByRole("button", { name: "I'm safe: Ada Lovelace" }).click();
  await expect(page.getByText("Could not save this safety check-in.", { exact: false }))
    .toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("button", { name: "I'm safe: Ada Lovelace" })).toBeEnabled();
  await page.evaluate(() => globalThis.releaseBlockedOpens());
  expect(await page.evaluate(() =>
    JSON.parse(localStorage.getItem("5-mins.locations.v1"))[0].people[0].safeAt,
  )).toBeFalsy();
});

test("a timed-out queued storage transaction cannot write later", async ({ page }) => {
  await page.goto("/install.html");
  const result = await page.evaluate(async () => {
    const { withStorageLock } = await import("/assets/js/storage-lock.js");
    const original = indexedDB.open;
    const read = {};
    let aborted = false;
    let closed = false;
    const transaction = {
      objectStore: () => ({ get: () => read }),
      abort: () => { aborted = true; },
    };
    const request = {};
    indexedDB.open = () => {
      queueMicrotask(() => {
        request.result = {
          transaction: () => transaction,
          close: () => { closed = true; },
        };
        request.onsuccess();
      });
      return request;
    };
    let writes = 0;
    try {
      await withStorageLock("test", "locks", "key", () => { writes++; });
    } catch {}
    read.onsuccess();
    indexedDB.open = original;
    return { writes, aborted, closed };
  });
  expect(result).toEqual({ writes: 0, aborted: true, closed: true });
});

for (const failure of ["missing", "invalid", "unreadable"]) {
  test(`home preserves the background watch list when location storage is ${failure}`, async ({
    page,
  }) => {
    await page.goto("/install.html");
    await page.evaluate(async () => {
      localStorage.setItem(
        "5-mins.locations.v1",
        JSON.stringify([{ id: "saved", name: "Saved", lat: 1, lon: 2 }]),
      );
      const { savePlaces } = await import("/assets/js/watch-db.js");
      await savePlaces();
    });
    await page.addInitScript((mode) => {
      const original = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "5-mins.locations.v1") {
          if (mode === "unreadable") throw new Error("storage unavailable");
          if (mode === "missing") return null;
          return "{invalid";
        }

        return original.call(this, key);
      };
    }, failure);
    await page.goto("/");
    await expect(page.locator("#empty-state")).toBeVisible();
    const places = await page.evaluate(async () => {
      const { loadPlaces } = await import("/assets/js/watch-db.js");
      return loadPlaces();
    });
    expect(places.map(({ id }) => id)).toEqual(["saved"]);
  });
}

test("home synchronizes an explicitly empty location list", async ({ page }) => {
  await page.goto("/install.html");
  await page.evaluate(async () => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([{ id: "saved", name: "Saved", lat: 1, lon: 2 }]),
    );
    const { savePlaces } = await import("/assets/js/watch-db.js");
    await savePlaces();
    localStorage.setItem("5-mins.locations.v1", "[]");
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(async () => {
    const { loadPlaces } = await import("/assets/js/watch-db.js");
    return loadPlaces();
  })).toEqual([]);
});

test("watch-list readers use readonly transactions and do not require writes", async ({
  page,
}) => {
  await page.goto("/install.html");
  const result = await page.evaluate(async () => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([{ id: "miami", name: "Miami", lat: 1, lon: 2 }]),
    );
    const { markSeen, savePlaces } = await import("/assets/js/watch-db.js");
    await savePlaces();
    await markSeen([["miami", "alert", 2]]);

    const originalTransaction = IDBDatabase.prototype.transaction;
    const modes = [];
    IDBDatabase.prototype.transaction = function (...args) {
      const mode = args[1] ?? "readonly";
      modes.push(mode);
      if (mode === "readwrite") {
        throw new Error("readers must not open write transactions");
      }
      return originalTransaction.apply(this, args);
    };

    try {
      const { loadPlaces, loadSeen } = await import("/assets/js/watch-db.js");
      const places = await loadPlaces();
      const seenRank = await loadSeen();
      return {
        placeIds: places.map(({ id }) => id),
        rank: seenRank("miami", "alert"),
        modes,
      };
    } finally {
      IDBDatabase.prototype.transaction = originalTransaction;
    }
  });

  expect(result).toEqual({
    placeIds: ["miami"],
    rank: 2,
    modes: ["readonly", "readonly"],
  });
});

test("a delayed watch-list write reads the latest location list after waiting", async ({
  page,
  context,
}) => {
  await page.goto("/install.html");
  await page.evaluate(async () => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([{ id: "old", name: "Old", lat: 1, lon: 2 }]),
    );
    const { savePlaces } = await import("/assets/js/watch-db.js");
    await savePlaces();
  });

  const staleTab = await context.newPage();
  await staleTab.goto("/install.html");
  const latestTab = await context.newPage();
  await latestTab.goto("/install.html");

  await page.evaluate(async () => {
    const request = indexedDB.open("5-mins");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = db.transaction("background", "readwrite");
    const store = transaction.objectStore("background");
    transaction.oncomplete = () => {
      globalThis.watchListBlockReleasedForTest = true;
      db.close();
    };
    const keepWriteQueued = () => {
      const get = store.get("places");
      get.onsuccess = () => {
        if (localStorage.getItem("watch-list-release-test") !== "true") {
          keepWriteQueued();
        }
      };
    };
    keepWriteQueued();
    globalThis.watchListBlockStartedForTest = true;
  });
  await page.waitForFunction(() => globalThis.watchListBlockStartedForTest);

  await staleTab.evaluate(async () => {
    const originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const transaction = originalTransaction.apply(this, args);
      if (args[1] === "readwrite") {
        globalThis.watchListWriteQueuedForTest = true;
      }
      return transaction;
    };
    const { savePlaces } = await import("/assets/js/watch-db.js");
    globalThis.delayedWatchListSaveForTest = savePlaces();
    globalThis.delayedWatchListSaveForTest.then(
      () => {
        globalThis.delayedWatchListSaveFinishedForTest = true;
      },
      (error) => {
        globalThis.delayedWatchListSaveErrorForTest = error.message;
      },
    );
  });
  await staleTab.waitForFunction(() => globalThis.watchListWriteQueuedForTest);

  await latestTab.evaluate(() => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([{ id: "new", name: "New", lat: 3, lon: 4 }]),
    );
    localStorage.setItem("watch-list-release-test", "true");
  });
  await page.waitForFunction(() => globalThis.watchListBlockReleasedForTest);
  await staleTab.waitForFunction(
    () =>
      globalThis.delayedWatchListSaveFinishedForTest ||
      globalThis.delayedWatchListSaveErrorForTest,
  );
  expect(
    await staleTab.evaluate(() => globalThis.delayedWatchListSaveErrorForTest),
  ).toBeUndefined();

  const places = await latestTab.evaluate(async () => {
    const { loadPlaces } = await import("/assets/js/watch-db.js");
    return loadPlaces();
  });
  expect(places.map(({ id }) => id)).toEqual(["new"]);
});
