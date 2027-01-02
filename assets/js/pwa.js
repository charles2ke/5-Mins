/**
 * Turns the site into an installable app.
 *
 * Registers the service worker that keeps the app usable offline and drives the
 * "Install app" button on the install page. Browsers that can install a web app (Chrome, Edge and
 * Samsung Internet on Android, Windows, Linux and macOS) fire
 * `beforeinstallprompt`; Safari on iOS, iPadOS and macOS installs from its own
 * menu instead, which is what the written instructions in the panel cover.
 */
const installPanel = document.querySelector("#install-panel");
const installedPanel = document.querySelector("#installed-panel");
const installButton = document.querySelector("#install-app");
const installStatus = document.querySelector("#install-status");

let deferredPrompt = null;

function isInstalled() {
  const standalone = ["standalone", "fullscreen", "minimal-ui"].some(
    (mode) => globalThis.matchMedia?.(`(display-mode: ${mode})`).matches,
  );
  // Safari on iOS and iPadOS reports home-screen apps here instead.
  return standalone || navigator.standalone === true;
}

function setStatus(message) {
  if (installStatus) {
    installStatus.textContent = message;
  }
}

function hideInstallUi() {
  deferredPrompt = null;
  if (installButton) installButton.hidden = true;
  if (installPanel) installPanel.hidden = true;
  if (installedPanel) installedPanel.hidden = false;
}

if (isInstalled()) {
  hideInstallUi();
}

globalThis.addEventListener("beforeinstallprompt", (event) => {
  // Keep the browser's own banner away so the button below can trigger it.
  event.preventDefault();
  deferredPrompt = event;
  if (installButton) installButton.hidden = false;
});

installButton?.addEventListener("click", async () => {
  const prompt = deferredPrompt;
  if (!prompt) return;

  deferredPrompt = null;
  installButton.disabled = true;
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice?.outcome === "accepted") {
      installButton.hidden = true;
      setStatus("Installing 5-Mins. It will appear with your other apps.");
    } else {
      deferredPrompt = prompt;
      setStatus("Installation cancelled. You can install 5-Mins at any time.");
    }
  } catch {
    setStatus(
      "This browser could not install 5-Mins. Use its menu to add the app to your home screen or dock.",
    );
  } finally {
    if (!installButton.hidden) installButton.disabled = false;
  }
});

globalThis.addEventListener("appinstalled", () => {
  hideInstallUi();
});

if (
  "serviceWorker" in navigator &&
  ["http:", "https:"].includes(globalThis.location.protocol)
) {
  // Only browsers with Periodic Background Sync get the worker that can check
  // the feeds while the app is closed; it includes everything sw.js does.
  const background = "PeriodicSyncManager" in globalThis;
  const worker = background
    ? "../../sw-background.js?v=20261231"
    : "../../sw.js?v=20261231";
  globalThis.addEventListener("load", () => {
    navigator.serviceWorker
      // Resolved against this module so the app also works from a subfolder,
      // such as the project page at /5-Mins/. The default scope is that same
      // folder, which covers the whole app.
      .register(new URL(worker, import.meta.url), {
        type: background ? "module" : "classic",
      })
      .catch(() => {
        // Offline support is a bonus: the app keeps working without it.
      });
  });
}
