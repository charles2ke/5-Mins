# 5-Mins

[![Sponsor](https://img.shields.io/badge/Sponsor-charles2ke-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/charles2ke)

Provide users an alert before a catastrophe or disaster. The crucial minutes to save lives. 

**Live site:** <https://charles2ke.github.io/5-Mins/>

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Screenshots](#screenshots)
- [Privacy](#privacy)
- [Alert sources](#alert-sources)
- [Live weather](#live-weather)
- [Active and past alerts](#active-and-past-alerts)
- [Alerts while 5-Mins is closed](#alerts-while-5-mins-is-closed)
- [Warning people](#warning-people)
- [City search](#city-search)
- [Running locally](#running-locally)
- [Tests](#tests)
- [Production readiness](#production-readiness)
- [Install it on your device](#install-it-on-your-device)
- [Third-party code](#third-party-code)
- [Deployment](#deployment)
- [Contributing](#contributing)
- [Security](#security)
- [Disclaimer](#disclaimer)

## How it works

1. **Add the places you watch** on the setup page — type a city and pick it
   from the suggestions, use your current location, or enter coordinates.
2. **Add the people to warn** for each place, with an email address or a phone
   number.
3. **Watch the map.** The home page pulls every alert reported for those places
   in the last 7 days from five free public feeds, colours each marker by its
   worst severity, and lets you warn people with one tap through email, text,
   WhatsApp or the system share sheet.

Everything runs in the browser: there is no account, no server and no API key,
and your locations and contacts never leave the device.

5-Mins is a small static website with four pages:

- **Home** — a world map of every disaster or catastrophe alert reported for
  the locations you watch over the last 7 days, with filters by country, city
  and severity.
- **Setup** — where you add the **locations** you care about and the **people**
  who must be warned about each of them.
- **Sources** — the free public feeds every alert comes from, and what happens
  to the data you enter.
- **Install** — how to install 5-Mins as an app on any device.

The site is published automatically from `main`.

## Features

### Home page

- World map with one marker per location, coloured by the most severe alert
  active there now and sized by how many are active.
- Filter the map and the list by **country**, **city** or **severity**. The city
  filter only offers cities from the selected country, the severity filter is a
  row of tick-able chips that takes **as many severities as you like** at once
  (no ctrl-click, so it works on a phone), and every filter is kept in the URL
  (`?country=japan&city=tokyo&severity=extreme%2Csevere`) so a filtered view can be
  shared.
- Every location card **folds away** with a click on its header; the alert count
  and the worst severity stay visible while it is folded.
- Click (or focus and press <kbd>Enter</kbd> on) a marker to highlight that
  location in the list below the map.
- A **live weather card** for every location: current temperature, a drawn
  condition icon, what it feels like, today's high and low, wind, humidity and
  precipitation, refreshed with the alerts. Rough weather (thunderstorms, snow,
  sleet or strong wind) is highlighted on the card.
- **Active now** is kept apart from what was only **reported in the last 7
  days**. Active alerts show when they expire, with a countdown, if the source
  publishes an end; they move to the history by themselves when it passes. Both
  lists are sorted with the most severe first and colour coded by severity
  (Extreme, Severe, Moderate, Minor).
- The same event reported by several feeds is **merged into one alert** that
  credits and links every source.
- **What to do** lists short safety steps for each active hazard, with links to
  official guides and, where a public one exists, shelter finders or the
  national preparedness site.
- **Saved alerts offline**: when no feed can be reached, the last alerts are
  shown with the time they were loaded and a warning that they may be stale. If
  only some feeds fail, the page names them, does not claim there are no alerts,
  and their earlier alerts stay saved for offline use when the feed and query
  radius can be identified. The saved time reflects the oldest retained feed
  coverage, even when that feed returned no alerts. Coverage older than seven
  days is discarded per feed when its age is known. Older snapshots without a
  recorded radius cannot be reused; snapshots without per-feed ages expire
  together using their saved time.
- Alerts that reach the whole planet, such as the NOAA space weather alerts, are
  listed once under a **Worldwide** card instead of on every location, and that
  card carries no local weather. A **Show worldwide alerts** switch hides that
  card when you only care about your own locations; the choice is kept in the
  URL as `?worldwide=0`.
- Refresh all alerts on demand: the button says **Refreshing…** while the feeds
  answer, and the time of the last successful refresh stays next to it so it is
  clear how fresh the map is.
- While a location has active alerts, each person can be warned
  through the apps already on the device: **Email** for an email address,
  **Text** and **WhatsApp** for a phone number, each opened with the alert, the
  place, an OpenStreetMap link and a request to confirm safety already written
  for you. **Share warning** hands the same message to the system share sheet,
  or copies it to the clipboard when the browser has none.
- While an alert is active, each person can mark themselves safe. A new alert
  clears those check-ins so everyone confirms again.

### Setup page

- Add any number of locations: type a city name and pick it from the
  autocomplete, use the browser's "Use my location" button, or enter
  coordinates by hand.
- City suggestions cover every known city worldwide and fill in the latitude,
  longitude, city and country of the city you choose, so the home page filters
  work straight away.
- Add and remove the people who should be alerted for each location, with an
  email address or phone number for each.
- **Alert settings** for each location: the radius, the minimum severity, the
  hazards that matter, and whether its notifications are critical and stay on
  screen until dismissed. The home page says how many alerts they hide. A
  minimum severity also hides events without a rating, such as most of NASA
  EONET, and US weather warnings follow the official zones, not the radius.
- **Move to another device**: export locations, people and alert settings to a
  JSON file, a link or a QR code, and import them after a preview. Importing
  updates matching locations while keeping this device's check-ins and seen
  alerts when their coordinates are unchanged. Moving a location resets its
  coordinate-specific check-ins and alert history.

### Everywhere

- A **Skip to…** link is the first stop of the keyboard, so the navigation can
  be jumped over on every page.
- A sticky navigation bar keeps the four pages one tap away while the alert list
  scrolls; the links sit in a pill bar that scrolls sideways on small screens.
- Dark and light themes: the site follows the system colour scheme, and the
  header toggle pins a theme that is remembered on the next visit.
- Locations and people are stored in the browser's `localStorage`, so they
  survive reloads and stay on your device unless you export them.
- Runs as an installable Progressive Web App on Android, iOS, iPadOS, Windows,
  macOS and Linux, and can reopen offline. The **Install** page carries the
  install button and the per-platform instructions.

## Screenshots

These are captured by the Playwright suite, so they always match the current
behaviour of the site.

![Home page showing the world map with markers for Miami and Tokyo and every alert from the last 7 days listed below it](docs/images/home-world-map.png)

*Home — every alert from the last 7 days on the world map, with the alert list underneath.*

![A location card with two active alerts, one of them expiring in 6 hours, above three past alerts in grey](docs/images/active-and-historical.png)

*Home — active alerts with their expiry, apart from what is no longer active.*

![One earthquake alert crediting USGS, GDACS and NASA EONET, with a details link for each](docs/images/merged-earthquake.png)

*Home — one earthquake reported by three feeds is one alert.*

![The home page offline, with a banner saying the saved alerts may be stale and the time they were loaded](docs/images/offline-stale-alerts.png)

*Home — reopened offline, with the age of the saved alerts.*

![Home page filtered to Japan, showing a single marker and only the Tokyo location](docs/images/home-filtered-by-country.png)

*Home — filtered to a single country; the city filter narrows to that country's
cities and the filters are kept in the URL.*

![Home page with a Worldwide card listing the NOAA space weather alert once, below the Miami and Tokyo cards](docs/images/home-worldwide-card.png)

*Home — alerts that reach the whole planet are listed once under Worldwide, with
no local weather card.*

![Home page with the Show worldwide alerts switch off and no Worldwide card](docs/images/home-worldwide-hidden.png)

*Home — the Show worldwide alerts switch hides the Worldwide card and says so in
the map summary.*

![Home page filtered to Extreme alerts, showing only the extreme alerts of each location](docs/images/home-filtered-by-severity.png)

*Home — filtered by severity; only alerts of the chosen severities are listed and
locations without one drop off the map.*

![Home page filtered to Extreme and Moderate alerts, showing both severities in the lists](docs/images/home-filtered-by-severities.png)

*Home — several severities can be selected together; the choice is kept in the
URL as `?severity=extreme%2Cmoderate`.*

![Home page with the Miami location card folded, showing only its heading, alert count and severity badge](docs/images/home-folded-location.png)

*Home — a folded location card keeps its alert count and worst severity in
view.*

![A location card with a live weather panel showing 28°C, a thunderstorm icon, feels like, high and low, wind, humidity and precipitation](docs/images/live-weather-card.png)

*Home — the live weather card shows the current conditions for each location
above its alerts.*

![A location card with a Share warning button and Email, Text and WhatsApp warning links next to each person](docs/images/warn-people-links.png)

*Home — warn the people of a location by email, text or WhatsApp, or share the
warning with any app on the device.*

![Setup page showing a location with its city, country and coordinates](docs/images/setup-page.png)

*Setup — add the locations you watch, with an optional city and country that
power the home page filters.*

![The location name field showing city suggestions for "Miam", with Miami, Miami Beach and Miami listed below the input](docs/images/city-autocomplete.png)

*Setup — start typing a city and pick it from the suggestions; the coordinates,
city and country are filled in for you.*

![Setup page showing a person added to the people to alert list for a location](docs/images/people-to-alert.png)

*Setup — add the people who must be warned about each location.*

![The alert settings of a location: radius, minimum severity, hazards and critical notifications](docs/images/location-alert-settings.png)

*Setup — choose which alerts matter for each location.*

![The import link and QR code on the setup page](docs/images/export-link-and-qr-code.png)

*Setup — move everything to another device with a link or QR code.*

The site follows your system's colour scheme, and the header toggle pins light
or dark for good:

| Light | Dark |
| --- | --- |
| ![The home page in light mode: a pale page with a light world map and the Dark mode toggle switched off](docs/images/theme-light.png) | ![The home page in dark mode: a deep navy page with a dark world map and the Dark mode toggle switched on](docs/images/theme-dark.png) |

![The install page with an "Install this app on your device" panel and an Install app button](docs/images/install-panel.png)

![The install page explaining that background alerts are not supported in this browser](docs/images/background-alerts-unsupported.png)

*Install — explains when background alerts are unsupported and when to refresh Home.*

![The sources page listing the five free public alert feeds behind 5-Mins](docs/images/sources-page.png)

## Privacy

5-Mins has no server, no account and no analytics. Locations and people live in
the browser's `localStorage` on your own device, and the only requests the site
makes are the public alert, weather and city-search feeds listed below — each
one gets nothing but a set of coordinates or the text you typed. Contacts are
never uploaded: they are only handed to your mail, messaging or WhatsApp app,
and only when you click a warning link yourself.

The last alerts are saved in `localStorage` too. Background alerts keep a copy
of the locations and their alert settings, without the people, in the browser's
IndexedDB.

An export contains the names and contacts of your people, and is not encrypted.
Import links carry it after the `#`, which browsers do not send to the server,
but anyone who gets the file, link or QR code can read it.

## Alert sources

| Source | Coverage |
| --- | --- |
| [US National Weather Service](https://www.weather.gov/documentation/services-web-api) | All warnings, watches and advisories issued for a US point in the last 7 days: hurricanes, tornadoes, floods, wildfires, tsunamis, winter storms, extreme heat and more. Only queried when a location falls inside a US/territory coverage bounding-box heuristic; the feed still rejects points it cannot map to a US forecast zone. |
| [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/fdsnws/event/1/) | Earthquakes of magnitude 4.5 or greater within 300 km of the location (or its own radius) in the last 7 days, worldwide. |
| [GDACS](https://www.gdacs.org/) | The European Commission and United Nations multi-hazard system: earthquakes, tropical cyclones, floods, volcanoes, droughts and wildfires within 1000 km of the location (or its own radius) in the last 7 days, worldwide. |
| [NASA EONET](https://eonet.gsfc.nasa.gov/) | Open and recently closed natural events — wildfires, severe storms, volcanic activity, floods, landslides and more — within 1000 km of the location (or its own radius) and updated in the last 7 days, worldwide. |
| [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/products/alerts-watches-and-warnings) | Geomagnetic storm, solar radiation storm and radio blackout alerts, watches and warnings from the last 7 days. These affect the whole planet, so they are shown for every location. |

Every feed is public and needs no API key. Each one is queried independently, so
if a feed is unavailable the alerts from the others are still shown along with
an explanation.

The world map outlines come from the
[Natural Earth](https://www.naturalearthdata.com/) 1:110m land vectors, which
are in the public domain. They are embedded as a simplified SVG path in
`assets/js/world-land.js`, so the map needs no map tiles, no API key and no
network access.

## Active and past alerts

- **An end time from the source decides.** Weather warnings that were updated or
  cancelled are replaced by the newer message. When an NWS message expires
  before its event ends, its text is marked as potentially out of date; the
  event remains active until its end time.
- **Events the source still lists as open** (GDACS, NASA EONET) are active until
  it closes them. If GDACS says a merged event is over, it stays over unless
  another feed has seen it again since, within the last day.
- **Space weather watches** are active until the end of the last day they
  predict a storm for.
- **Everything else**, such as an earthquake, has no end time and counts as
  active for 24 hours after the last report.

Reports are merged only across different feeds, and only for the same hazard at
about the same time and place: within 100 km and 5 minutes for earthquakes, and
10 to 300 km with overlapping dates for floods, storms, volcanoes, wildfires and
landslides. Droughts and US weather warnings are never merged this way.

One limit: if the weather service shrinks a warning so that it no longer covers
your location, the feed stops returning the newer message, and the old one may
look active until its original end time.

## Alerts while 5-Mins is closed

Turn on **Background alerts** on the Install page to be notified of new Severe
and Extreme alerts while no page is open. This uses
[Periodic Background Sync](https://developer.mozilla.org/docs/Web/API/Web_Periodic_Background_Synchronization_API),
so the check runs on your device and needs no server.

Save your locations on Setup before enabling background alerts. If the saved
location list is missing or invalid, 5-Mins keeps any existing background
watch list rather than replacing it.

| Platform | Background alerts |
| --- | --- |
| Chrome or Edge on Android, Windows, macOS and Linux | Yes, once installed. The browser decides when to check: often no more than once or twice a day. |
| iPhone and iPad, any browser | Unsupported; load Home or manually refresh it to discover new alerts. |
| Safari on macOS, and Firefox | Unsupported; load Home or manually refresh it to discover new alerts. |

**Do not rely on this as your only warning**: a notification can come hours
late. Web Push would be faster and reach more platforms, but it needs a server
that knows your locations and polls the feeds, so it is not part of 5-Mins.

## Live weather

Each location card shows the current conditions from the
[Open-Meteo forecast API](https://open-meteo.com/en/docs), a free, key-less feed
that needs no account. The card draws the condition (clear, cloud, fog, rain,
sleet, snow or thunderstorm, day or night) and lists the temperature, what it
feels like, today's high and low, wind, humidity and precipitation. If the
lookup is unavailable the card says so and the alerts are still shown.

## Warning people

5-Mins never sends a message itself and has no server, so a warning is handed
to the apps the device already has:

| Integration | What it opens |
| --- | --- |
| `mailto:` | The default mail app, with the subject and body of the warning filled in, for a person whose contact is an email address. |
| `sms:` | The default messaging app, with the warning as the message, for a person whose contact is a phone number. |
| [WhatsApp click to chat](https://faq.whatsapp.com/5913398998672934) (`wa.me`) | WhatsApp (or WhatsApp Web), with the warning ready to send to that number. |
| [Web Share API](https://developer.mozilla.org/docs/Web/API/Navigator/share) | The system share sheet, so the warning can go to any app installed on the device. Browsers without it copy the warning to the clipboard instead. |
| [OpenStreetMap](https://www.openstreetmap.org/) | Every warning carries a link that pins the location on a real map. |

No account or API key is involved. 5-Mins never uploads your contacts and never
sends anything on its own: a contact is only handed to the mail, messaging or
WhatsApp app you pick, and only when you click one of these links yourself.

## City search

The location name field on the setup page is an autocomplete backed by the
[Open-Meteo geocoding API](https://open-meteo.com/en/docs/geocoding-api), a
free, key-less search over the worldwide GeoNames city database. Choosing a
suggestion fills in the coordinates, city and country of that city. If the
lookup is unavailable the field keeps working as a plain text box, so a
location can always be added by entering coordinates manually.

## Running locally

The site is plain HTML, CSS and JavaScript modules — no build step. Serve the
repository root with any static server:

```bash
npm start          # python3 -m http.server 4173
# then open http://127.0.0.1:4173
```

## Tests

End-to-end tests use [Playwright](https://playwright.dev/) with the alert feeds
stubbed out, so they run offline:

```bash
npm ci
npx playwright install --with-deps chromium
npm test
```

The `Tests` workflow runs them on every push and pull request and uploads the
Playwright HTML report (including screenshots) as a build artifact.

## Production readiness

5-Mins is a static, browser-only PWA with no server, accounts, API keys, or
environment variables. The
[production-readiness checklist](docs/production-readiness.md) records which
enterprise controls apply and why server-oriented controls are not applicable.

## Install it on your device

Open https://charles2ke.github.io/5-Mins/ in a modern browser. Chrome and Edge
offer **Install app**; Safari on iPhone, iPad and macOS offers **Add to Home
Screen** or **Add to Dock** from its Share or File menu.

## Third-party code

QR codes are drawn by
[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4 (MIT
licence), included unmodified in `assets/js/vendor/`.

## Deployment

The `Deploy to GitHub Pages` workflow publishes the site to GitHub Pages on
every push to `main`. Enable it once in **Settings → Pages** by selecting
**GitHub Actions** as the source.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, tests, and release
guidance.

## Security

See [SECURITY.md](SECURITY.md) for supported versions and private vulnerability
reporting.

## Disclaimer

5-Mins is an informational tool and does not replace official warning systems.
Always follow the instructions of your local emergency services.
