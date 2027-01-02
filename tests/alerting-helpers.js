export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const miami = {
  id: "miami",
  name: "Miami home",
  city: "Miami",
  country: "United States",
  lat: 25.7617,
  lon: -80.1918,
  people: [{ id: "ada", name: "Ada Lovelace", contact: "ada@example.com" }],
};

export const ago = (offset) => new Date(Date.now() - offset);
export const gdacsTime = (date) => date.toISOString().slice(0, 19);

export function weatherAlert(id, props = {}) {
  return {
    properties: {
      id: `urn:oid:${id}`,
      event: "Hurricane Warning",
      severity: "Extreme",
      headline: `Headline of ${id}`,
      areaDesc: "Miami-Dade, FL",
      sent: ago(2 * HOUR).toISOString(),
      effective: ago(2 * HOUR).toISOString(),
      expires: ago(-6 * HOUR).toISOString(),
      ...props,
    },
  };
}

export function usgsQuake(id, time, mag = 6.2) {
  return {
    id,
    geometry: { type: "Point", coordinates: [-80.3, 25.4, 10] },
    properties: {
      mag,
      place: "40 km SW of Miami, Florida",
      time: time.getTime(),
      url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}`,
    },
  };
}

export function gdacsEvent(eventtype, eventid, props = {}, coordinates = [-80.35, 25.45]) {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates },
    properties: {
      eventtype,
      eventid,
      alertlevel: "Orange",
      name: `GDACS event ${eventid}`,
      fromdate: gdacsTime(ago(3 * HOUR)),
      todate: gdacsTime(ago(3 * HOUR)),
      iscurrent: "true",
      url: { report: `https://www.gdacs.org/report.aspx?eventid=${eventid}` },
      ...props,
    },
  };
}

/** Stubs every feed; `feeds` can be changed between two refreshes. */
export async function stub(target, feeds = {}) {
  const features = (key) => (route) =>
    route.fulfill({ json: { features: feeds[key] ?? [] } });
  await target.route("https://api.weather.gov/**", features("weather"));
  await target.route("https://earthquake.usgs.gov/**", features("usgs"));
  await target.route("https://www.gdacs.org/**", features("gdacs"));
  await target.route("https://eonet.gsfc.nasa.gov/**", (route) =>
    route.fulfill({ json: { events: feeds.eonet ?? [] } }),
  );
  await target.route("https://services.swpc.noaa.gov/**", (route) =>
    route.fulfill({ json: feeds.space ?? [] }),
  );
  await target.route("https://api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        current: {
          temperature_2m: 27,
          apparent_temperature: 29,
          relative_humidity_2m: 70,
          precipitation: 0,
          weather_code: 2,
          wind_speed_10m: 14,
          is_day: 1,
        },
        daily: { temperature_2m_max: [30], temperature_2m_min: [22] },
      },
    }),
  );
  return feeds;
}

/** Seeds once, so what the app stores afterwards survives a reload. */
export async function seed(page, locations) {
  await page.addInitScript((value) => {
    if (localStorage.getItem("5-mins.locations.v1") === null) {
      localStorage.setItem("5-mins.locations.v1", value);
    }
  }, JSON.stringify(locations));
}

export const activeAlerts = (page) => page.locator("[data-alerts] [data-alert]");
export const pastAlerts = (page) => page.locator("[data-past-alerts] [data-alert]");

export async function attach(page, testInfo, name) {
  await page.evaluate(() => scrollTo(0, 0));
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
}
