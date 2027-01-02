import { expect, test } from "@playwright/test";

const cityMatches = {
  results: [
    {
      id: 4164138,
      name: "Miami",
      latitude: 25.77427,
      longitude: -80.19366,
      country: "United States",
      admin1: "Florida",
    },
    {
      id: 4996718,
      name: "Miami Beach",
      latitude: 25.79065,
      longitude: -80.13005,
      country: "United States",
      admin1: "Florida",
    },
    {
      id: 3441894,
      name: "Miami",
      latitude: -34.86667,
      longitude: -56.16667,
      country: "Uruguay",
      admin1: "Montevideo",
    },
  ],
};

test.beforeEach(async ({ page }) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({ json: { results: [] } }),
  );
  await page.goto("/setup.html");
});

async function addLocation(
  page,
  {
    name = "Miami",
    city = "Miami",
    country = "United States",
    lat = "25.7617",
    lon = "-80.1918",
  } = {},
) {
  await page.getByLabel("Location name").fill(name);
  // "City" alone also matches the "City suggestions" listbox.
  await page.getByLabel("City", { exact: true }).fill(city);
  await page.getByLabel("Country").fill(country);
  await page.getByLabel("Latitude").fill(lat);
  await page.getByLabel("Longitude").fill(lon);
  await page.getByRole("button", { name: "Add location" }).click();
}

test("shows the empty state before any location is added", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "5-Mins" })).toBeVisible();
  await expect(page.getByText("No locations yet.")).toBeVisible();
});

test("adds a location with its city and country", async ({ page }, testInfo) => {
  await addLocation(page);

  await expect(page.getByRole("heading", { name: "Miami" })).toBeVisible();
  await expect(page.getByText("Miami, United States")).toBeVisible();
  await expect(page.getByText("25.7617, -80.1918")).toBeVisible();

  await testInfo.attach("setup-page", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
});

test("adds and removes people to alert for a location", async ({
  page,
}, testInfo) => {
  await addLocation(page);

  await page.getByLabel("Person name").fill("Ada Lovelace");
  await page.getByLabel("Email or phone").fill("ada@example.com");
  await page.getByRole("button", { name: "Add person" }).click();

  await expect(page.locator("[data-person]")).toHaveCount(1);
  await expect(page.getByText("ada@example.com")).toBeVisible();

  await testInfo.attach("people-to-alert", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.locator("[data-person]")).toHaveCount(0);
  await expect(
    page.getByText("Nobody will be alerted for this location yet."),
  ).toBeVisible();
});

test("keeps locations and people after a reload", async ({ page }) => {
  await addLocation(page);
  await page.getByLabel("Person name").fill("Grace Hopper");
  await page.getByLabel("Email or phone").fill("+1 555 0100");
  await page.getByRole("button", { name: "Add person" }).click();

  await page.reload();

  await expect(page.getByRole("heading", { name: "Miami" })).toBeVisible();
  await expect(page.getByText("Grace Hopper")).toBeVisible();
});

test("keeps a stored location when one person is malformed", async ({
  page,
}) => {
  await page.evaluate(() => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([
        {
          id: "miami",
          name: "Miami",
          city: "Miami",
          country: "United States",
          lat: 25.7617,
          lon: -80.1918,
          people: [
            { id: "ada", name: "Ada Lovelace", contact: "ada@example.com" },
            { id: "invalid", name: "", contact: "" },
          ],
        },
      ]),
    );
  });
  await page.reload();

  await expect(page.getByRole("heading", { name: "Miami" })).toBeVisible();
  await expect(page.getByText("Ada Lovelace")).toBeVisible();
  await expect(page.locator("[data-person]")).toHaveCount(1);
});

test("keeps a location saved before city and country existed", async ({
  page,
}) => {
  await page.evaluate(() => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([
        { id: "legacy", name: "Cabin", lat: 45.5, lon: -122.6, people: [] },
      ]),
    );
  });
  await page.reload();

  await expect(page.getByRole("heading", { name: "Cabin" })).toBeVisible();
  await expect(page.locator("[data-location-place]")).toBeHidden();
});

test("keeps a failed background sync warning across reload until another tab syncs successfully", async ({
  page,
  context,
}) => {
  await page.evaluate(() => {
    indexedDB.open = () => {
      throw new DOMException("Storage is unavailable", "UnknownError");
    };
  });
  await addLocation(page);

  const warning = page.locator("#background-sync-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText(
    "background-alert watch list could not be updated",
  );

  await page.getByRole("button", { name: "Show link and QR code" }).click();
  await expect(warning).toBeVisible();

  await page.reload();
  await expect(warning).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.goto("/setup.html");
  await otherTab.getByLabel("Person name").fill("Ada Lovelace");
  await otherTab.getByLabel("Email or phone").fill("ada@example.com");
  await otherTab.getByRole("button", { name: "Add person" }).click();
  await expect(warning).toBeHidden();
});

test("keeps the background sync warning when saving the locations fails", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "5-mins.locations.v1",
      JSON.stringify([
        { id: "saved", name: "Saved", lat: 1, lon: 2, people: [] },
      ]),
    );
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "5-mins.locations.v1") {
        throw new DOMException("Storage is unavailable", "QuotaExceededError");
      }
      return originalSetItem.call(this, key, value);
    };
  });
  await page.reload();
  await addLocation(page, { name: "New", city: "New", country: "Test" });

  const warning = page.locator("#background-sync-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText(
    "background-alert watch list could not be updated",
  );
  await expect(warning).toContainText("A later save will retry");

  await page.reload();
  await expect(warning).toBeVisible();
  await expect(page.getByRole("heading", { name: "Saved" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "New" })).toHaveCount(0);
});

test("closes an import preview when locations change in another tab", async ({
  page,
  context,
}) => {
  await addLocation(page, { name: "Home" });
  await page.locator("#import-input").setInputFiles({
    name: "export.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        app: "5-mins",
        version: 1,
        locations: [
          {
            id: "imported",
            name: "Imported",
            lat: 10,
            lon: 20,
            people: [],
          },
        ],
      }),
    ),
  });
  await expect(page.locator("#import-preview")).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.goto("/setup.html");
  await addLocation(otherTab, { name: "Away" });

  await expect(page.locator("#import-preview")).toBeHidden();
  await expect(page.locator("#transfer-status")).toContainText(
    "Your locations changed in another tab",
  );
  await expect(page.locator("[data-location]")).toHaveCount(2);
});

test("closes an import preview after local setup changes", async ({ page }) => {
  await addLocation(page, { name: "Home" });
  await page.locator("#import-input").setInputFiles({
    name: "export.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      app: "5-mins", version: 1,
      locations: [{ id: "imported", name: "Imported", lat: 10, lon: 20, people: [] }],
    })),
  });
  await expect(page.locator("#import-preview")).toBeVisible();
  await addLocation(page, { name: "Away" });
  await expect(page.locator("#import-preview")).toBeHidden();
  await expect(page.locator("#transfer-status")).toContainText("Your locations changed");
});

test("reports failed settings and import saves without discarding the preview", async ({ page }) => {
  await addLocation(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "5-mins.locations.v1") throw new Error("storage unavailable");
      return original.call(this, key, value);
    };
  });
  await page.locator("[data-watch-form]").evaluate((form) => {
    form.closest("details").open = true;
  });
  await page.getByRole("button", { name: "Save alert settings" }).click();
  await expect(page.locator("[data-watch-status]")).toBeEmpty();
  await expect(page.locator("#background-sync-warning")).toContainText(
    "Your setup changes could not be saved",
  );
  await page.locator("#import-input").setInputFiles({
    name: "export.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      app: "5-mins", version: 1,
      locations: [{ id: "imported", name: "Imported", lat: 10, lon: 20, people: [] }],
    })),
  });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator("#import-preview")).toBeVisible();
  await expect(page.locator("#transfer-status")).toContainText("could not be saved");
  await expect(page.locator("#transfer-status")).not.toContainText(/^Imported/);
});

test("rejects invalid coordinates", async ({ page }) => {
  await addLocation(page, { name: "Nowhere", lat: "999", lon: "0" });
  await expect(
    page.getByText("Latitude must be a number between -90 and 90."),
  ).toBeVisible();
  await expect(page.locator("[data-location]")).toHaveCount(0);
});

test("imports only locations with valid coordinates", async ({ page }) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { parseImport } = await import("/assets/js/transfer.js");
    const base = { name: "Place", lat: 1, lon: 2, people: [] };
    const invalid = [null, "", "   ", "nope", true, [], {}];
    const locations = [
      ...["lat", "lon"].flatMap((key) =>
        invalid.map((value) => ({ ...base, [key]: value })),
      ),
      { ...base, lat: undefined },
      { ...base, lon: undefined },
      { ...base, lat: 91 },
      { ...base, lon: -181 },
      { ...base, name: "Zero", lat: 0, lon: "0" },
      { ...base, name: "Boundary", lat: "-90", lon: 180 },
    ];
    const payload = (entries) =>
      JSON.stringify({ app: "5-mins", version: 1, locations: entries });
    const parsed = parseImport(payload(locations));
    let error;
    try {
      parseImport(payload([locations[0]]));
    } catch (caught) {
      error = caught.message;
    }
    return {
      skipped: parsed.skipped,
      coordinates: parsed.locations.map(({ name, lat, lon }) => ({ name, lat, lon })),
      error,
    };
  });
  expect(result.skipped).toBe(18);
  expect(result.coordinates).toEqual([
    { name: "Zero", lat: 0, lon: 0 },
    { name: "Boundary", lat: -90, lon: 180 },
  ]);
  expect(result.error).toBe("This export contains no usable locations.");
});

test("imports discard device-local alert state from every location", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { exportData, parseImport } = await import("/assets/js/transfer.js");
    const localState = {
      alertIds: ["seen"],
      alertValidity: { seen: 123 },
      alertsAsOf: 100,
      alertWatchChange: "local-watch-change",
      alertFeedVersions: { feed: { time: 100, order: 2 } },
      alertIdVersions: { seen: { feed: { time: 100, order: 2 } } },
    };
    const saved = {
      id: "saved",
      name: "Saved",
      lat: 1,
      lon: 2,
      people: [{ id: "person", name: "Ada", contact: "ada@example.com", safeAt: "2026-01-01T00:00:00.000Z" }],
      ...localState,
    };
    const payload = {
      app: "5-mins",
      version: 1,
      locations: [
        saved,
        {
          id: "new",
          name: "New",
          lat: 3,
          lon: 4,
          people: [{ id: "new-person", name: "Grace", contact: "grace@example.com", safeAt: "2026-01-02T00:00:00.000Z" }],
          ...localState,
        },
      ],
    };
    const exported = exportData([saved]);
    const parsed = parseImport(JSON.stringify(payload));
    return {
      exportedLocation: exported.locations[0],
      parsed: parsed.locations.map((location) => ({
        alertIds: location.alertIds,
        hasImportedState: [
          "alertValidity",
          "alertsAsOf",
          "alertWatchChange",
          "alertFeedVersions",
          "alertIdVersions",
        ].some((key) => Object.hasOwn(location, key)),
        safeAt: location.people[0].safeAt,
      })),
    };
  });

  for (const key of [
    "alertIds",
    "alertValidity",
    "alertsAsOf",
    "alertWatchChange",
    "alertFeedVersions",
    "alertIdVersions",
  ]) {
    expect(result.exportedLocation).not.toHaveProperty(key);
  }
  expect(result.exportedLocation.people[0]).not.toHaveProperty("safeAt");
  expect(result.parsed).toEqual([
    {
      alertIds: [],
      hasImportedState: false,
      safeAt: null,
    },
    {
      alertIds: [],
      hasImportedState: false,
      safeAt: null,
    },
  ]);
});

test("import preview preserves local state and marks changed alert watches", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { mergeImport, parseImport } = await import("/assets/js/transfer.js");
    const current = [{
      id: "home",
      name: "Home",
      lat: 1,
      lon: 2,
      watch: {
        radiusKm: null,
        minSeverity: "Severe",
        hazards: ["storm", "flood"],
        critical: false,
      },
      alertIds: ["seen"],
      alertValidity: { seen: 123 },
      alertsAsOf: 100,
      alertWatchChange: "pending-change",
      alertFeedVersions: { feed: { time: 100, order: 2 } },
      alertIdVersions: { seen: { feed: { time: 100, order: 2 } } },
      people: [{
        id: "person",
        name: "Ada",
        contact: "ada@example.com",
        safeAt: "2026-01-01T00:00:00.000Z",
      }],
    }];
    const original = JSON.stringify(current);
    const imported = parseImport(JSON.stringify({
      app: "5-mins",
      version: 1,
      locations: [{
        id: "home",
        name: "Home",
        lat: 1,
        lon: 2,
        watch: {
          radiusKm: null,
          minSeverity: "Severe",
          hazards: ["flood", "storm"],
          critical: false,
        },
        alertWatchChange: "forged-change",
        alertFeedVersions: { forged: { time: 999, order: 99 } },
        alertIdVersions: { forged: { forged: { time: 999, order: 99 } } },
        people: [
          { id: "person", name: "Ada", contact: "ada@example.com" },
          { id: "new-person", name: "Grace", contact: "grace@example.com" },
        ],
      }],
    })).locations;
    const preview = mergeImport(current, imported);
    const confirm = mergeImport(current, imported);
    const changed = parseImport(JSON.stringify({
      app: "5-mins",
      version: 1,
      locations: [{
        id: "home",
        name: "Home",
        lat: 1,
        lon: 2,
        watch: {
          radiusKm: null,
          minSeverity: "Severe",
          hazards: ["storm"],
          critical: false,
        },
        people: [{ id: "person", name: "Ada", contact: "ada@example.com" }],
      }],
    })).locations;
    const changedMerge = mergeImport(current, changed);
    return {
      unchanged: JSON.stringify(current) === original,
      previewState: preview.locations[0],
      confirmState: confirm.locations[0],
      changedWatchToken: changedMerge.locations[0].alertWatchChange,
    };
  });

  expect(result.unchanged).toBe(true);
  for (const merged of [result.previewState, result.confirmState]) {
    expect(merged.alertIds).toEqual(["seen"]);
    expect(merged.alertValidity).toEqual({ seen: 123 });
    expect(merged.alertsAsOf).toBe(100);
    expect(merged.alertFeedVersions).toEqual({ feed: { time: 100, order: 2 } });
    expect(merged.alertIdVersions).toEqual({
      seen: { feed: { time: 100, order: 2 } },
    });
    expect(merged.alertWatchChange).toBe("pending-change");
    expect(merged.people.map(({ id, safeAt }) => [id, safeAt])).toEqual([
      ["person", "2026-01-01T00:00:00.000Z"],
      ["new-person", null],
    ]);
  }
  expect(result.changedWatchToken).toEqual(expect.any(String));
  expect(result.changedWatchToken).not.toBe("pending-change");
});

test("moving an imported location resets its coordinate-specific state", async ({
  page,
}) => {
  await page.goto("/setup.html");
  const result = await page.evaluate(async () => {
    const { mergeImport, parseImport } = await import("/assets/js/transfer.js");
    const { loadSeen, markSeen } = await import("/assets/js/watch-db.js");
    const current = [{
      id: "home",
      name: "Home",
      lat: 1,
      lon: 2,
      alertIds: ["seen"],
      alertValidity: { seen: 123 },
      alertsAsOf: 100,
      alertWatchChange: "pending-change",
      alertFeedVersions: { feed: { time: 100, order: 2 } },
      alertIdVersions: { seen: { feed: { time: 100, order: 2 } } },
      people: [{
        id: "person",
        name: "Ada",
        contact: "ada@example.com",
        safeAt: "2026-01-01T00:00:00.000Z",
      }],
    }];
    await markSeen([["home", "seen-alert", 1]]);
    const incoming = parseImport(JSON.stringify({
      app: "5-mins",
      version: 1,
      locations: [{
        id: "home",
        name: "Home",
        lat: 3,
        lon: 4,
        people: [{ id: "person", name: "Ada", contact: "ada@example.com" }],
      }],
    })).locations;
    const moved = mergeImport(current, incoming).locations[0];
    const seenRank = await loadSeen();
    return {
      moved,
      oldSeenRank: seenRank("home", "seen-alert"),
      newSeenRank: seenRank(moved.id, "seen-alert"),
    };
  });

  expect(result.moved.id).not.toBe("home");
  expect(result.moved.alertIds).toEqual([]);
  for (const key of [
    "alertValidity",
    "alertsAsOf",
    "alertWatchChange",
    "alertFeedVersions",
    "alertIdVersions",
  ]) {
    expect(result.moved).not.toHaveProperty(key);
  }
  expect(result.moved.people[0].safeAt).toBeNull();
  expect(result.oldSeenRank).toBe(1);
  expect(result.newSeenRank).toBe(Number.POSITIVE_INFINITY);
});

test("removes a location", async ({ page }) => {
  await addLocation(page);
  await page.getByRole("button", { name: "Remove location" }).click();
  await expect(page.locator("[data-location]")).toHaveCount(0);
  await expect(page.getByText("No locations yet.")).toBeVisible();
});

test("links back to the home page map", async ({ page }) => {
  await page.getByRole("link", { name: "Home" }).click();
  await expect(
    page.getByRole("heading", { name: "World map of recent alerts" }),
  ).toBeVisible();
});

async function stubCities(page, body = cityMatches, status = 200) {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    status === 200
      ? route.fulfill({ json: body })
      : route.fulfill({ status, body: "boom" }),
  );
}

test("suggests known cities and fills in their coordinates", async ({
  page,
}, testInfo) => {
  await stubCities(page);

  const request = page.waitForRequest(/geocoding-api\.open-meteo\.com/);
  await page.getByLabel("Location name").fill("Miam");
  expect(new URL((await request).url()).searchParams.get("name")).toBe("Miam");

  const options = page.getByRole("option");
  await expect(options).toHaveCount(3);
  await expect(options.first()).toContainText("Miami");
  await expect(options.first()).toContainText("Florida, United States");

  await testInfo.attach("city-autocomplete", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  await options.first().click();

  await expect(page.getByLabel("Location name")).toHaveValue(
    "Miami, Florida, United States",
  );
  await expect(page.getByLabel("Latitude")).toHaveValue("25.7743");
  await expect(page.getByLabel("Longitude")).toHaveValue("-80.1937");
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Miami");
  await expect(page.getByLabel("Country")).toHaveValue("United States");
  await expect(page.getByRole("option")).toHaveCount(0);

  await page.getByRole("button", { name: "Add location" }).click();
  await expect(
    page.getByRole("heading", { name: "Miami, Florida, United States" }),
  ).toBeVisible();
  await expect(page.getByText("25.7743, -80.1937")).toBeVisible();
  await expect(page.locator("[data-location-place]")).toHaveText(
    "Miami, United States",
  );
});

test("picks a city suggestion with the keyboard", async ({ page }) => {
  await stubCities(page);

  await page.getByLabel("Location name").fill("Miam");
  await expect(page.getByRole("option")).toHaveCount(3);

  await page.getByLabel("Location name").press("ArrowDown");
  await page.getByLabel("Location name").press("ArrowDown");
  await expect(page.getByRole("option").nth(1)).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByLabel("Location name").press("Enter");
  await expect(page.getByLabel("Location name")).toHaveValue(
    "Miami Beach, Florida, United States",
  );
  await expect(page.getByLabel("Latitude")).toHaveValue("25.7906");
  await expect(page.locator("[data-location]")).toHaveCount(0);
});

test("says when no city matches and still allows a manual location", async ({
  page,
}) => {
  await stubCities(page, { results: [] });

  await page.getByLabel("Location name").fill("Zzzz");
  await expect(page.getByText("No cities match “Zzzz”.")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);

  await page.getByLabel("Latitude").fill("25.7617");
  await page.getByLabel("Longitude").fill("-80.1918");
  await page.getByRole("button", { name: "Add location" }).click();
  await expect(page.getByRole("heading", { name: "Zzzz" })).toBeVisible();
});

test("keeps the form usable when the city lookup fails", async ({ page }) => {
  await stubCities(page, null, 500);

  await page.getByLabel("Location name").fill("Miami");
  await expect(
    page.getByText("City suggestions are unavailable right now"),
  ).toBeVisible();

  await page.getByLabel("Latitude").fill("25.7617");
  await page.getByLabel("Longitude").fill("-80.1918");
  await page.getByRole("button", { name: "Add location" }).click();
  await expect(page.getByRole("heading", { name: "Miami" })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
  });

  test("keeps a long name and address on screen", async ({
    page,
  }, testInfo) => {
    await addLocation(page, {
      name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch",
      city: "Llanfairpwllgwyngyll",
      country: "United Kingdom",
      lat: "53.2232",
      lon: "-4.2041",
    });
    await page.getByLabel("Person name").fill("Alexandria Konstantinopoulou");
    await page
      .getByLabel("Email or phone")
      .fill("alexandria.konstantinopoulou@international-example.org");
    await page.getByRole("button", { name: "Add person" }).click();
    await expect(page.locator("[data-person]")).toHaveCount(1);

    // The remove button stays beside the name instead of being pushed past
    // the edge of the screen, and the page never scrolls sideways.
    const screenWidth = await page.evaluate(
      () => document.documentElement.clientWidth,
    );
    const removeRight = await page
      .getByRole("button", { name: "Remove location" })
      .evaluate((node) => node.getBoundingClientRect().right + window.scrollX);
    expect(removeRight).toBeLessThanOrEqual(screenWidth);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(screenWidth);

    await testInfo.attach("setup-phone-long-names", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  });
});
