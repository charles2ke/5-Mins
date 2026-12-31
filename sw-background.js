/**
 * Service worker for browsers with Periodic Background Sync: everything sw.js
 * does, plus a check of the alert feeds while no page is open. It is a
 * module worker, which not every browser runs, so the others keep sw.js.
 */
import "./sw.js?v=20261231";
import { CHECK_TAG, checkPlaces } from "./assets/js/background.js?v=20261231";

self.addEventListener("periodicsync", (event) => {
  if (event.tag === CHECK_TAG) {
    event.waitUntil(checkPlaces(self.registration));
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clients) => {
        const scope = new URL(self.registration.scope);
        const home = new URL("./", scope).href;
        const client = clients.find((candidate) => {
          const url = new URL(candidate.url);
          return (
            url.origin === scope.origin &&
            (url.pathname === scope.pathname ||
              url.pathname === new URL("index.html", scope).pathname)
          );
        });
        if (!client) return self.clients.openWindow(home);
        const focused = (await client.focus().catch(() => null)) ?? client;
        // Reloads the alerts, which the open page may have fetched hours ago.
        await focused.navigate(home).catch(() => {});
        return focused;
      }),
  );
});
