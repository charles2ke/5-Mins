/**
 * Service worker for the installed 5-Mins app.
 *
 * It keeps a copy of the app shell (HTML, CSS, modules and icons) so the app
 * still opens on a phone, tablet or desktop that is offline or on a flaky
 * connection. Alert feeds are never answered from this cache: the page keeps
 * the last alerts itself, so it can always show how old they are.
 */
// Keep this cache generation aligned with every `?v=` on the module graph.
const CACHE_NAME = "5-mins-shell-v7";

/** Everything needed to render the app without a network connection. */
const APP_SHELL = [
  "./",
  "./index.html",
  "./setup.html",
  "./sources.html",
  "./install.html",
  "./manifest.webmanifest",
  "./assets/styles.css",
  "./assets/js/home.js?v=20261231",
  "./assets/js/setup.js?v=20261231",
  "./assets/js/alert-cache.js?v=20261231",
  "./assets/js/alerts.js?v=20261231",
  "./assets/js/autocomplete.js?v=20261231",
  "./assets/js/background-alerts.js?v=20261231",
  "./assets/js/background.js?v=20261231",
  "./assets/js/cities.js?v=20261231",
  "./assets/js/guidance.js?v=20261231",
  "./assets/js/hazards.js?v=20261231",
  "./assets/js/merge.js?v=20261231",
  "./assets/js/notify.js?v=20261231",
  "./assets/js/places.js?v=20261231",
  "./assets/js/world-land.js?v=20261231",
  "./assets/js/worldmap.js?v=20261231",
  "./assets/js/pwa.js?v=20261231",
  "./assets/js/store.js?v=20261231",
  "./assets/js/storage-lock.js?v=20261231",
  "./assets/js/theme.js?v=20261231",
  "./assets/js/transfer.js?v=20261231",
  "./assets/js/vendor/qrcode-generator.js?v=20261231",
  "./assets/js/watch-db.js?v=20261231",
  "./assets/js/weather.js?v=20261231",
  "./assets/icons/icon.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function cacheResponse(cache, request, response) {
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone());
  }
  return response;
}

/**
 * Serves the cached asset straight away and refreshes it in the background, so
 * a new deploy is picked up on the next launch without a cache version bump.
 */
async function staleWhileRevalidate(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(event.request);
  const update = fetch(event.request).then((response) =>
    cacheResponse(cache, event.request, response),
  );

  if (cached) {
    event.waitUntil(update.catch(() => {}));
    return cached;
  }
  return update;
}

/** Keeps the app up to date when online and still opens it when offline. */
async function networkFirst(event) {
  const cache = await caches.open(CACHE_NAME);
  try {
    return await fetch(event.request).then((response) =>
      cacheResponse(cache, event.request, response),
    );
  } catch (error) {
    const cached =
      (await cache.match(event.request)) ?? (await cache.match("./index.html"));
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  // Alert, earthquake and city lookups are cross-origin: leave them alone so
  // the page always talks to the live feeds.
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(event));
    return;
  }

  event.respondWith(staleWhileRevalidate(event));
});
