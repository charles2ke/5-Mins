import { expect, test } from "@playwright/test";

for (const failure of ["missing", "invalid", "unreadable"]) {
  test(`home preserves the background watch list when location storage is ${failure}`, async ({
    page,
  }) => {
    await page.goto("/install.html");
    await page.evaluate(async () => {
      const { savePlaces } = await import("/assets/js/watch-db.js");
      await savePlaces([{ id: "saved", name: "Saved", lat: 1, lon: 2 }]);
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
    const { savePlaces } = await import("/assets/js/watch-db.js");
    await savePlaces([{ id: "saved", name: "Saved", lat: 1, lon: 2 }]);
    localStorage.setItem("5-mins.locations.v1", "[]");
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(async () => {
    const { loadPlaces } = await import("/assets/js/watch-db.js");
    return loadPlaces();
  })).toEqual([]);
});
