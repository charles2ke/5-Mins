import { expect, test } from "@playwright/test";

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
