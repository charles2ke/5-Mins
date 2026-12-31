import { expect, test } from "@playwright/test";

test.use({ channel: "chromium" });

async function prepareBackgroundAlerts(
  page,
  {
    failIndexedDB = false,
    failLocalStorage = false,
    invalidLocation = false,
    invalidCoordinate = "not-a-coordinate",
    missingLocation = false,
    seedExistingPlaces = false,
  } = {},
) {
  await page.addInitScript(
    ({
      failIndexedDB: shouldFailIndexedDB,
      failLocalStorage: shouldFailLocalStorage,
      invalidLocation: shouldUseInvalidLocation,
      invalidCoordinate: invalidCoordinateValue,
      missingLocation: shouldUseMissingLocation,
      seedExistingPlaces: shouldSeedExistingPlaces,
    }) => {
      if (shouldUseMissingLocation) {
        localStorage.removeItem("5-mins.locations.v1");
      } else {
        localStorage.setItem(
          "5-mins.locations.v1",
          JSON.stringify(shouldUseInvalidLocation ? [
            {
              id: "miami",
              name: "Miami home",
              lat: 25.7617,
              lon: -80.1918,
              watch: { hazards: ["storm"], critical: true },
              people: [{ name: "Ada", contact: "ada@example.com" }],
            },
            { id: "invalid", name: "Broken", lat: invalidCoordinateValue, lon: 2 },
          ] : [
            {
              id: "miami",
              name: "Miami home",
              lat: 25.7617,
              lon: -80.1918,
              watch: { hazards: ["storm"], critical: true },
              people: [{ name: "Ada", contact: "ada@example.com" }],
            },
          ]),
        );
      }
      if (!("PeriodicSyncManager" in globalThis)) {
        globalThis.PeriodicSyncManager = class {};
      }
      const tags = new Set();
      globalThis.periodicSyncTagsForTest = tags;
      globalThis.periodicSyncCallsForTest = [];
      Object.assign(PeriodicSyncManager.prototype, {
        register: async (tag) => {
          periodicSyncCallsForTest.push(tag);
          tags.add(tag);
        },
        unregister: async (tag) => tags.delete(tag),
        getTags: async () => [...tags],
      });
      navigator.permissions.query = async () => ({ state: "granted" });
      if (shouldSeedExistingPlaces || shouldFailLocalStorage) {
        const request = indexedDB.open("5-mins", 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("background");
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction("background", "readwrite");
          transaction.objectStore("background").put(
            [{ id: "old", name: "Previously saved", lat: 1, lon: 2 }],
            "places",
          );
          transaction.oncomplete = () => {
            db.close();
            globalThis.watchDbSeededForTest = true;
          };
        };
        if (shouldFailLocalStorage) {
          const originalGetItem = Storage.prototype.getItem;
          Storage.prototype.getItem = function (key) {
            if (key === "5-mins.locations.v1") {
              throw new DOMException("Storage is unavailable", "SecurityError");
            }
            return originalGetItem.call(this, key);
          };
        }
      }
      if (shouldFailIndexedDB) {
        indexedDB.open = () => {
          throw new DOMException("Storage is unavailable", "UnknownError");
        };
      }
    },
    {
      failIndexedDB,
      failLocalStorage,
      invalidLocation,
      invalidCoordinate,
      missingLocation,
      seedExistingPlaces,
    },
  );
}

test("enabling background alerts migrates the watch list without contacts", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page);
  await page.goto("/install.html");

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  const places = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("places");
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
  expect(places).toEqual([
    {
      id: "miami",
      name: "Miami home",
      lat: 25.7617,
      lon: -80.1918,
      watch: {
        radiusKm: null,
        minSeverity: "",
        hazards: ["storm"],
        critical: true,
      },
    },
  ]);
  expect(JSON.stringify(places)).not.toContain("ada@example.com");
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([
    "5-mins-check",
  ]);
});

test("does not enable background alerts when the watch list cannot be saved", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page, { failIndexedDB: true });
  await page.goto("/install.html");

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await toggle.click();

  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#background-status")).toContainText(
    "Could not update the watch list for background alerts",
  );
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([]);
});

test("does not enable background alerts with an invalid saved location", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page, { invalidLocation: true });
  await page.goto("/install.html");

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#background-status")).toContainText(
    "Could not update the watch list for background alerts",
  );
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([]);
});

test("strict saved coordinates reject coercions but accept numeric inputs", async ({
  page,
}) => {
  await page.goto("/install.html");
  const result = await page.evaluate(async () => {
    const { loadLocationsStrict } = await import("/assets/js/store.js");
    const base = { id: "place", name: "Place", lat: 1, lon: 2 };
    const read = (location) =>
      loadLocationsStrict({ getItem: () => JSON.stringify([location]) });

    return Object.fromEntries(
      ["lat", "lon"].map((coordinate) => {
        const invalid = [null, "", "  ", true].map((value) =>
          read({ ...base, [coordinate]: value }) === null,
        );
        const zero = read({ ...base, [coordinate]: 0 })?.[0]?.[coordinate];
        const numericString = read({
          ...base,
          [coordinate]: "1.25",
        })?.[0]?.[coordinate];
        const outOfRange = read({
          ...base,
          [coordinate]: coordinate === "lat" ? 91 : 181,
        }) === null;
        return [coordinate, { invalid, zero, numericString, outOfRange }];
      }),
    );
  });

  expect(result).toEqual({
    lat: {
      invalid: [true, true, true, true],
      zero: 0,
      numericString: 1.25,
      outOfRange: true,
    },
    lon: {
      invalid: [true, true, true, true],
      zero: 0,
      numericString: 1.25,
      outOfRange: true,
    },
  });
});

test("does not replace saved watches when a saved coordinate is null", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page, {
    invalidLocation: true,
    invalidCoordinate: null,
    seedExistingPlaces: true,
  });
  await page.goto("/install.html");
  await page.waitForFunction(() => globalThis.watchDbSeededForTest);

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#background-status")).toContainText(
    "Could not update the watch list for background alerts",
  );
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([]);

  const places = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("places");
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
  expect(places).toEqual([
    { id: "old", name: "Previously saved", lat: 1, lon: 2 },
  ]);
});

test("does not clear saved watches when the location-list key is missing", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page, {
    missingLocation: true,
    seedExistingPlaces: true,
  });
  await page.goto("/install.html");
  await page.waitForFunction(() => globalThis.watchDbSeededForTest);

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("#background-status")).toContainText(
    "Could not update the watch list for background alerts",
  );
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([]);

  const places = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("places");
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
  expect(places).toEqual([
    { id: "old", name: "Previously saved", lat: 1, lon: 2 },
  ]);
});

test("does not replace the background watch list when local storage is unreadable", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await prepareBackgroundAlerts(page, { failLocalStorage: true });
  await page.goto("/install.html");
  await page.waitForFunction(() => globalThis.watchDbSeededForTest);

  const toggle = page.getByRole("switch", { name: "Background alerts" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.evaluate(() => periodicSyncTagsForTest.add("5-mins-check"));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#background-status")).toContainText(
    "Background alerts remain on and may use an older saved list.",
  );
  expect(await page.evaluate(() => periodicSyncCallsForTest)).toEqual([]);

  const places = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("5-mins");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction("background")
            .objectStore("background")
            .get("places");
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
  expect(places).toEqual([
    { id: "old", name: "Previously saved", lat: 1, lon: 2 },
  ]);
});

test("notification clicks choose an in-scope client and focus before navigating", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const [worker] = context.serviceWorkers();
  expect(worker.url()).toContain("sw-background.js");

  const sequence = await worker.evaluate(async () => {
    const originalMatchAll = self.clients.matchAll;
    const actions = [];
    const scope = new URL(self.registration.scope);
    const outsideScope = {
      url: "https://outside.invalid/",
      focus: async () => actions.push("outside focus"),
      navigate: async () => actions.push("outside navigate"),
    };
    const setup = {
      url: new URL("setup.html", scope).href,
      focus: async () => actions.push("setup focus"),
      navigate: async () => actions.push("setup navigate"),
    };
    const inScope = {
      url: new URL("index.html?severity=severe", scope).href,
      focus: async () => {
        actions.push("focus");
        return inScope;
      },
      navigate: async (url) => actions.push(`navigate ${url}`),
    };
    self.clients.matchAll = async () => [outsideScope, setup, inScope];
    try {
      const event = new Event("notificationclick");
      let work;
      Object.assign(event, {
        notification: { close() {} },
        waitUntil(promise) {
          work = promise;
        },
      });
      self.dispatchEvent(event);
      await work;
      return actions;
    } finally {
      self.clients.matchAll = originalMatchAll;
    }
  });

  expect(sequence).toEqual([
    "focus",
    `navigate ${new URL("./", worker.url()).href}`,
  ]);
});

test("notification clicks leave Setup untouched and open Home", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["notifications"]);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const [worker] = context.serviceWorkers();
  const actions = await worker.evaluate(async () => {
    const originalMatchAll = self.clients.matchAll;
    const originalOpenWindow = self.clients.openWindow;
    const actions = [];
    const scope = new URL(self.registration.scope);
    self.clients.matchAll = async () => [{
      url: new URL("setup.html", scope).href,
      focus: async () => actions.push("setup focused"),
      navigate: async () => actions.push("setup navigated"),
    }];
    self.clients.openWindow = async (url) => actions.push(`open ${url}`);
    try {
      const event = new Event("notificationclick");
      let work;
      Object.assign(event, {
        notification: { close() {} },
        waitUntil(promise) { work = promise; },
      });
      self.dispatchEvent(event);
      await work;
      return actions;
    } finally {
      self.clients.matchAll = originalMatchAll;
      self.clients.openWindow = originalOpenWindow;
    }
  });
  expect(actions).toEqual([`open ${new URL("./", worker.url()).href}`]);
});
