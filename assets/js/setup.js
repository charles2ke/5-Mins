import { createCityAutocomplete } from "./autocomplete.js?v=20261231";
import { hazardLabel, HAZARDS } from "./hazards.js?v=20261231";
import {
  followOtherTabs,
  loadLocations,
  MAX_RADIUS_KM,
  MIN_RADIUS_KM,
  normaliseLocation,
  normalisePerson,
  normaliseWatch,
  saveLocations,
} from "./store.js?v=20261231";
import { describePlace } from "./places.js?v=20261231";
import {
  drawQrCode,
  exportData,
  importLink,
  MAX_IMPORT_BYTES,
  mergeImport,
  parseImport,
  readImportHash,
} from "./transfer.js?v=20261231";
import { savePlaces } from "./watch-db.js?v=20261231";

const locationForm = document.querySelector("#location-form");
const locationFormError = document.querySelector("#location-form-error");
const locationList = document.querySelector("#locations");
const emptyState = document.querySelector("#empty-state");
const useMyLocationButton = document.querySelector("#use-my-location");
const locationNameInput = document.querySelector("#location-name");
const citySuggestions = document.querySelector("#city-suggestions");
const cityStatus = document.querySelector("#city-status");

const locationTemplate = document.querySelector("#location-template");
const personTemplate = document.querySelector("#person-template");

const exportFileButton = document.querySelector("#export-file");
const exportLinkButton = document.querySelector("#export-link");
const importFileButton = document.querySelector("#import-file");
const importInput = document.querySelector("#import-input");
const transferStatus = document.querySelector("#transfer-status");
const transferError = document.querySelector("#transfer-error");
const backgroundSyncWarning = document.querySelector("#background-sync-warning");
const shareExport = document.querySelector("#share-export");
const exportUrl = document.querySelector("#export-url");
const qrCode = document.querySelector("#qr-code");
const qrNote = document.querySelector("#qr-note");
const importPreview = document.querySelector("#import-preview");
const importHeading = document.querySelector("#import-heading");
const importList = document.querySelector("#import-list");
const importNote = document.querySelector("#import-note");
const importConfirm = document.querySelector("#import-confirm");
const importCancel = document.querySelector("#import-cancel");

let locations = loadLocations();
/** Locations read from a file or link, waiting for the reader to confirm. */
let pendingImport = null;
let backgroundSyncSaveGeneration = 0;
let backgroundSyncSaveQueue = Promise.resolve();
const BACKGROUND_SYNC_PENDING_KEY = "5-mins.background-sync-pending.v1";
const SETUP_SAVE_WARNING =
  "Your setup changes could not be saved. Check browser storage; they will be lost if you reload.";
const BACKGROUND_SYNC_WARNING =
  "The background-alert watch list could not be updated. Check browser storage; it may be out of date. A later save will retry.";

function showError(element, message) {
  element.textContent = message;
  element.hidden = false;
}

function clearError(element) {
  element.textContent = "";
  element.hidden = true;
}

function readBackgroundSyncPending() {
  try {
    return globalThis.localStorage.getItem(BACKGROUND_SYNC_PENDING_KEY);
  } catch {
    return undefined;
  }
}

function showBackgroundSyncWarning(message = BACKGROUND_SYNC_WARNING) {
  backgroundSyncWarning.textContent = message;
  backgroundSyncWarning.hidden = false;
}

function clearBackgroundSyncWarning() {
  backgroundSyncWarning.textContent = "";
  backgroundSyncWarning.hidden = true;
}

function syncBackgroundSyncWarning() {
  const pending = readBackgroundSyncPending();
  if (pending === null) {
    clearBackgroundSyncWarning();
  } else if (pending === undefined) {
    showBackgroundSyncWarning(
      "The background-alert watch list may be out of date; browser storage is unavailable, so its status cannot be verified.",
    );
  } else {
    showBackgroundSyncWarning();
  }
}

function createBackgroundSyncToken() {
  return globalThis.crypto?.randomUUID?.() ??
    `sync-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function persist(invalidateImport = true) {
  if (invalidateImport && pendingImport !== null) {
    closePreview();
    transferStatus.textContent =
      "Your locations changed. The import preview was closed; review the import again before importing.";
  }
  const locationsSaved = saveLocations(locations);
  // A link or QR code on screen would no longer match what is stored.
  hideShare();
  const generation = ++backgroundSyncSaveGeneration;
  const token = createBackgroundSyncToken();
  let markerSaved = false;
  try {
    globalThis.localStorage.setItem(BACKGROUND_SYNC_PENDING_KEY, token);
    markerSaved = true;
  } catch {
    // Keep the in-page warning even when the browser cannot persist its marker.
  }
  if (!locationsSaved) {
    showBackgroundSyncWarning(
      markerSaved
        ? `${SETUP_SAVE_WARNING} ${BACKGROUND_SYNC_WARNING}`
        : `${SETUP_SAVE_WARNING} This warning may not survive a reload because browser storage is unavailable.`,
    );
    return false;
  }
  const save = backgroundSyncSaveQueue
    .catch(() => {})
    .then(() => savePlaces());
  backgroundSyncSaveQueue = save;
  save.then(
    () => {
      if (generation === backgroundSyncSaveGeneration) {
        let pending = readBackgroundSyncPending();
        if (pending === token) {
          try {
            globalThis.localStorage.removeItem(BACKGROUND_SYNC_PENDING_KEY);
            pending = null;
          } catch {
            // Leave the warning visible if the successful sync cannot be recorded.
          }
        }
        if (pending === null) clearBackgroundSyncWarning();
        else syncBackgroundSyncWarning();
      }
    },
    () => {
      if (generation === backgroundSyncSaveGeneration) {
        if (!markerSaved) {
          showBackgroundSyncWarning(
            `${BACKGROUND_SYNC_WARNING} This warning may not survive a reload because browser storage is unavailable.`,
          );
        } else if (readBackgroundSyncPending() === token) {
          showBackgroundSyncWarning();
        } else {
          syncBackgroundSyncWarning();
        }
      }
    },
  );
  return true;
}

function renderPeople(node, location) {
  const list = node.querySelector("[data-people]");
  const empty = node.querySelector("[data-people-empty]");
  list.textContent = "";
  empty.hidden = location.people.length > 0;

  for (const person of location.people) {
    const item = personTemplate.content.firstElementChild.cloneNode(true);
    item.querySelector("[data-person-name]").textContent = person.name;
    item.querySelector("[data-person-contact]").textContent = person.contact;
    item
      .querySelector("[data-remove-person]")
      .addEventListener("click", () => {
        location.people = location.people.filter(
          (candidate) => candidate.id !== person.id,
        );
        persist();
        renderPeople(node, location);
      });
    list.append(item);
  }
}

function watchSummary({ radiusKm, minSeverity, hazards, critical }) {
  return [
    radiusKm === null ? "default radius" : `${radiusKm} km`,
    minSeverity ? `${minSeverity} or worse` : "any severity",
    hazards.length === 0 ? "all hazards" : hazards.map(hazardLabel).join(", "),
    critical && "critical",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderWatch(node, location) {
  const form = node.querySelector("[data-watch-form]");
  const summary = node.querySelector("[data-watch-summary]");
  const status = node.querySelector("[data-watch-status]");
  const error = node.querySelector("[data-watch-error]");

  const chips = node.querySelector("[data-hazards]");
  for (const { key, label } of HAZARDS) {
    const chip = document.createElement("label");
    chip.className = "chip";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "hazards";
    input.value = key;
    input.checked = location.watch.hazards.includes(key);
    chip.append(input, label);
    chips.append(chip);
  }
  form.elements.radiusKm.value = location.watch.radiusKm ?? "";
  form.elements.minSeverity.value = location.watch.minSeverity;
  form.elements.critical.checked = location.watch.critical;
  summary.textContent = watchSummary(location.watch);

  form.addEventListener("input", () => {
    status.textContent = "";
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const input = form.elements.radiusKm;
    const radiusKm = input.value === "" ? null : input.valueAsNumber;
    const watch = normaliseWatch({
      radiusKm,
      minSeverity: data.get("minSeverity"),
      hazards: data.getAll("hazards"),
      critical: data.has("critical"),
    });
    // normaliseWatch drops an unusable radius; say so instead of ignoring it.
    // A number field also reads as empty when its text is not a number.
    if (watch.radiusKm !== radiusKm || input.validity.badInput) {
      status.textContent = "";
      showError(
        error,
        `The radius must be between ${MIN_RADIUS_KM} and ${MAX_RADIUS_KM} km, or empty for the default.`,
      );
      return;
    }
    clearError(error);
    if (location.watch.minSeverity !== watch.minSeverity ||
        JSON.stringify([...location.watch.hazards].sort()) !== JSON.stringify([...watch.hazards].sort())) {
      location.alertWatchChange = createBackgroundSyncToken();
    }
    location.watch = watch;
    const saved = persist();
    summary.textContent = watchSummary(watch);
    status.textContent = saved ? "Saved." : "";
  });
}

function renderLocation(location) {
  const node = locationTemplate.content.firstElementChild.cloneNode(true);
  node.dataset.locationId = location.id;
  node.querySelector("[data-location-name]").textContent = location.name;

  const place = node.querySelector("[data-location-place]");
  const placeLabel = describePlace(location);
  place.textContent = placeLabel;
  place.hidden = placeLabel === "";

  node.querySelector("[data-location-coords]").textContent =
    `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;

  node
    .querySelector("[data-remove-location]")
    .addEventListener("click", () => {
      locations = locations.filter(
        (candidate) => candidate.id !== location.id,
      );
      persist();
      render();
    });

  const personForm = node.querySelector("[data-person-form]");
  const personError = node.querySelector("[data-person-error]");
  personForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(personForm);
    try {
      const person = normalisePerson({
        name: data.get("name"),
        contact: data.get("contact"),
      });
      location.people.push(person);
      persist();
      personForm.reset();
      clearError(personError);
      renderPeople(node, location);
    } catch (error) {
      showError(personError, error.message);
    }
  });

  renderPeople(node, location);
  renderWatch(node, location);
  locationList.append(node);
}

function render() {
  exportFileButton.disabled = locations.length === 0;
  exportLinkButton.disabled = locations.length === 0;
  locationList.textContent = "";
  emptyState.hidden = locations.length > 0;
  for (const location of locations) {
    renderLocation(location);
  }
}

const cityAutocomplete = createCityAutocomplete({
  input: locationNameInput,
  list: citySuggestions,
  status: cityStatus,
  onSelect(city) {
    locationForm.elements.lat.value = city.lat.toFixed(4);
    locationForm.elements.lon.value = city.lon.toFixed(4);
    // Fill the filter fields too, so a suggested city can be filtered on the
    // home map without retyping it.
    locationForm.elements.city.value = city.name;
    locationForm.elements.country.value = city.country;
    clearError(locationFormError);
  },
});

locationForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(locationForm);
  try {
    const location = normaliseLocation({
      name: data.get("name"),
      city: data.get("city"),
      country: data.get("country"),
      lat: data.get("lat"),
      lon: data.get("lon"),
    });
    locations.push(location);
    persist();
    locationForm.reset();
    cityAutocomplete.reset();
    clearError(locationFormError);
    render();
  } catch (error) {
    showError(locationFormError, error.message);
  }
});

useMyLocationButton.addEventListener("click", () => {
  if (!navigator.geolocation) {
    showError(
      locationFormError,
      "This browser cannot share your location. Enter coordinates manually.",
    );
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (position) => {
      locationForm.elements.lat.value = position.coords.latitude.toFixed(4);
      locationForm.elements.lon.value = position.coords.longitude.toFixed(4);
      clearError(locationFormError);
    },
    () => {
      showError(
        locationFormError,
        "Could not read your location. Enter coordinates manually.",
      );
    },
  );
});

/* ------------------------------------------------------- export and import */

function hideShare() {
  shareExport.hidden = true;
  exportUrl.value = "";
  qrCode.textContent = "";
}

function resetTransfer() {
  clearError(transferError);
  transferStatus.textContent = "";
  hideShare();
}

function closePreview() {
  pendingImport = null;
  importPreview.hidden = true;
}

/** Nothing is stored before the reader has seen what the import contains. */
function previewImport(text) {
  resetTransfer();
  closePreview();
  let parsed;
  try {
    parsed = parseImport(text);
  } catch (error) {
    showError(transferError, error.message);
    return;
  }

  pendingImport = parsed.locations;
  importList.textContent = "";
  for (const location of parsed.locations) {
    const item = document.createElement("li");
    const count = location.people.length;
    item.textContent = `${location.name}: ${count} ${count === 1 ? "person" : "people"}, ${watchSummary(location.watch)}`;
    importList.append(item);
  }
  const { replaced } = mergeImport(locations, parsed.locations);
  importNote.textContent = [
    replaced > 0 &&
      `${replaced} already on this device will be replaced, including its people.`,
    parsed.skipped > 0 && `${parsed.skipped} unusable entries are left out.`,
    "Your other locations stay as they are.",
  ]
    .filter(Boolean)
    .join(" ");
  importPreview.hidden = false;
  importHeading.focus();
}

exportFileButton.addEventListener("click", () => {
  resetTransfer();
  const json = JSON.stringify(exportData(locations), null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `5-mins-export-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  transferStatus.textContent =
    "Export created. The file contains the contacts of your people: keep it private.";
});

exportLinkButton.addEventListener("click", () => {
  resetTransfer();
  const link = importLink(exportData(locations), document.baseURI);
  const code = drawQrCode(link);
  exportUrl.value = link;
  qrNote.hidden = code !== null;
  if (code) qrCode.append(code);
  shareExport.hidden = false;
});

exportUrl.addEventListener("focus", () => exportUrl.select());

importFileButton.addEventListener("click", () => importInput.click());

importInput.addEventListener("change", async () => {
  const [file] = importInput.files;
  if (!file) return;
  try {
    if (file.size > MAX_IMPORT_BYTES) {
      throw new Error("This file is too large to be a 5-Mins export.");
    }
    previewImport(await file.text());
  } catch (error) {
    showError(transferError, error.message);
  } finally {
    // Lets the same file be picked again.
    importInput.value = "";
  }
});

importConfirm.addEventListener("click", () => {
  const count = pendingImport.length;
  const previous = locations;
  ({ locations } = mergeImport(locations, pendingImport));
  if (!persist(false)) {
    locations = previous;
    transferStatus.textContent =
      "The import preview is still open because the imported locations could not be saved.";
    return;
  }
  closePreview();
  render();
  transferStatus.textContent = `Imported ${count} ${count === 1 ? "location" : "locations"}.`;
});

importCancel.addEventListener("click", closePreview);

function importFromHash() {
  const text = readImportHash(window.location.hash);
  if (text === null) return;
  // The link carries contacts, so it should not linger in the address bar.
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
  previewImport(text);
}

window.addEventListener("hashchange", importFromHash);

followOtherTabs(
  () => locations,
  (setupChanged) => {
    // A check-in is not shown here, so it need not clear a half-typed form.
    if (!setupChanged) return;
    hideShare();
    if (pendingImport !== null) {
      closePreview();
      transferStatus.textContent =
        "Your locations changed in another tab. The import preview was closed; review the import again before importing.";
    }
    render();
  },
);

window.addEventListener("storage", (event) => {
  if (
    event.key === BACKGROUND_SYNC_PENDING_KEY ||
    event.key === null
  ) {
    syncBackgroundSyncWarning();
  }
});

syncBackgroundSyncWarning();
render();
importFromHash();
