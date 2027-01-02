/**
 * Short safety steps per hazard and links to official help. The steps are a
 * reminder of widely published advice; local authorities always come first.
 */
const READY = "https://www.ready.gov";

const CHECKLISTS = {
  earthquake: {
    url: `${READY}/earthquakes`,
    steps: [
      "Drop, cover and hold on until the shaking stops.",
      "Expect aftershocks; stay away from damaged buildings.",
      "If you smell gas, leave and call from outside.",
      "On the coast, move to high ground after a long or strong quake.",
    ],
  },
  tsunami: {
    url: `${READY}/tsunamis`,
    steps: [
      "Go to high ground or inland now; do not wait to see the wave.",
      "Go on foot if roads are blocked.",
      "Stay there until officials say it is safe: more waves can follow.",
    ],
  },
  storm: {
    url: `${READY}/severe-weather`,
    steps: [
      "Leave at once if you are told to evacuate.",
      "Shelter in an inside room away from windows; use the lowest floor only if it is not at risk of flooding.",
      "Bring in or tie down loose objects before the wind rises.",
      "Charge phones and keep a torch and drinking water at hand.",
    ],
  },
  flood: {
    url: `${READY}/floods`,
    steps: [
      "Move to higher ground; leave if you are told to.",
      "Never walk or drive through flood water.",
      "Switch off electricity if water may reach it and it is safe to do so.",
      "Keep documents and medicine in a waterproof bag.",
    ],
  },
  wildfire: {
    url: `${READY}/wildfires`,
    steps: [
      "Leave early; do not wait for an order if you feel unsafe.",
      "Close windows and doors, and turn off gas if you can.",
      "Wear a well-fitting mask (N95 or FFP2) in smoke.",
    ],
  },
  volcano: {
    url: `${READY}/volcanoes`,
    steps: [
      "Follow evacuation orders and avoid river valleys downstream.",
      "In ashfall, stay inside with windows and doors closed.",
      "Outside, cover your eyes, nose and mouth.",
    ],
  },
  winter: {
    url: `${READY}/winter-weather`,
    steps: [
      "Stay off the roads if you can.",
      "Dress in dry layers and watch for frostbite.",
      "Never run a generator or grill indoors: carbon monoxide kills.",
    ],
  },
  heat: {
    url: `${READY}/heat`,
    steps: [
      "Stay somewhere cool and drink water often.",
      "Never leave people or animals in a parked car.",
      "Check on older neighbours and anyone living alone.",
      "Confusion or fainting is an emergency: call for help.",
    ],
  },
  drought: {
    url: `${READY}/drought`,
    steps: [
      "Follow local limits on water use.",
      "Store drinking water and avoid anything that can spark a fire.",
    ],
  },
  landslide: {
    url: `${READY}/landslides-debris-flow`,
    steps: [
      "Leave at once if you hear rumbling or see the ground move.",
      "Stay away from the slide area and from river valleys below it.",
    ],
  },
};

/** The checklist of each hazard in `hazards` that has one. */
export function checklistsFor(hazards) {
  return [...new Set(hazards)]
    .filter((hazard) => Object.hasOwn(CHECKLISTS, hazard))
    .map((hazard) => ({ hazard, ...CHECKLISTS[hazard] }));
}

export const PREPARE_LINKS = [
  { label: "Build an emergency kit", url: `${READY}/kit` },
  { label: "Make a family plan", url: `${READY}/plan` },
];

const HELP = [
  {
    names: ["united states", "united states of america", "usa", "us"],
    links: [
      {
        label: "FEMA disaster recovery centers",
        url: "https://www.fema.gov/disaster/recovery/disaster-recovery-centers",
      },
      {
        label: "Red Cross open shelters",
        url: "https://www.redcross.org/get-help/disaster-relief-and-recovery-services/find-an-open-shelter.html",
      },
    ],
  },
  {
    names: ["canada"],
    links: [{ label: "Get Prepared Canada", url: "https://www.getprepared.gc.ca/" }],
  },
  {
    names: ["united kingdom", "uk", "great britain"],
    links: [{ label: "GOV.UK Prepare", url: "https://prepare.campaign.gov.uk/" }],
  },
];

/** Listed for every other country, or when a location has none. */
const HELP_ELSEWHERE = [
  {
    label: "Find your national Red Cross or Red Crescent",
    url: "https://www.ifrc.org/national-societies-directory",
  },
];

export function helpLinksFor(country) {
  const name = String(country ?? "").trim().toLowerCase();
  return HELP.find((entry) => entry.names.includes(name))?.links ?? HELP_ELSEWHERE;
}
