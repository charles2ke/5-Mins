/**
 * Service worker for browsers with Periodic Background Sync: everything sw.js
 * does, plus a check of the alert feeds while no page is open. It is a
 * module worker, which not every browser runs, so the others keep sw.js.
 */
import "./sw.js";
import { CHECK_TAG, checkPlaces } from "./assets/js/background.js";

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
        const home = new URL("./", self.registration.scope).href;
        const [client] = clients;
        if (!client) return self.clients.openWindow(home);
        // Reloads the alerts, which the open page may have fetched hours ago.
        await client.navigate(home).catch(() => {});
        return client.focus();
      }),
  );
});
