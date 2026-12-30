import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobLocation, joinAddress, placeJob, textPlace } from "../australianLocation.js";

describe("jobLocation", () => {
  it("is the city with its state's code, or whichever of the two is known", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", false), "Sydney NSW");
    assert.equal(jobLocation("Darwin", "Northern Territory", false), "Darwin NT");
    assert.equal(jobLocation(null, "Queensland", false), "Queensland");
    assert.equal(jobLocation("Cairns", null, false), "Cairns");
  });

  it("is null when nothing is known, blank or missing, so a card shows no location at all", () => {
    for (const [city, state] of [
      [null, null],
      ["", ""],
      ["  ", null],
      [null, " "],
    ] as const)
      assert.equal(jobLocation(city, state, false), null);
  });

  it("shows a remote job's place, or says it's remote in Australia when it has none", () => {
    assert.equal(jobLocation("Sydney", "New South Wales", true), "Sydney NSW");
    assert.equal(jobLocation(null, null, true), "Remote (Australia)");
  });

  it("names a place once when city and state are the same", () => {
    assert.equal(jobLocation("Australian Capital Territory", "Australian Capital Territory", false), "Australian Capital Territory");
  });
});

const place = (text: string) => placeJob([{ text }]);
const isAustralian = (text: string) => place(text).country === "Australia";

describe("placeJob reads a location's text", () => {
  for (const [text, city, state] of [
    ["Sydney, NSW", "Sydney", "New South Wales"],
    ["Sydney, New South Wales, Australia", "Sydney", "New South Wales"],
    ["Melbourne", "Melbourne", "Victoria"],
    ["Gold Coast", "Gold Coast", "Queensland"],
    ["Waterloo, Sydney", "Sydney", "New South Wales"],
    ["Singapore OR Sydney", "Sydney", "New South Wales"],
    ["Richmond VIC Australia", "Richmond", "Victoria"],
    ["Geelong Victoria", "Geelong", "Victoria"],
    ["AU Queensland Remote", null, "Queensland"],
    ["Remote, South Australia", null, "South Australia"],
    ["Sydney-New South Wales-Australia", "Sydney", "New South Wales"],
    ["Hobart, TAS", "Hobart", "Tasmania"],
    ["Canberra, ACT", "Canberra", "Australian Capital Territory"],
    ["Remote - Australia", null, null],
  ] as const) {
    it(text, () => assert.deepEqual(place(text), { city, state, country: "Australia" }));
  }

  for (const text of ["Remote", "APAC", "Remote - US", "London, United Kingdom", "Seattle", "Auckland, New Zealand", "Ultimo"]) {
    it(`${text} isn't Australian`, () => assert.equal(isAustralian(text), false));
  }
});

const OVERSEAS = [
  "San Francisco, CA | New York City, NY | Seattle, WA",
  "Dayton, OH; Seattle, WA",
  "Bellevue, WA, USA",
  "Bellevue WA 98004",
  "London - Victoria",
  "US TX VICTORIA 4206 NORTH MAIN STREET",
  "Victoria BC V8W 3M9",
  "Brisbane, CA, United States",
  "Melbourne, FL",
  "Perth, Perthshire",
  "Newcastle upon Tyne, Tyne and Wear",
  "York, PA; Tukwila, WA",
  "Albany, NY | Bothell, WA",
  "Newcastle, WA",
  "Newcastle, DE",
  "Perth, Ontario, Canada",
  "Melbourne, United States",
  "Victoria, Seychelles",
  "Victoria Island, Lagos",
  "Newcastle, GB",
  "Newcastle, Ireland",
  "Newcastle, Staffordshire",
  "UK - Newcastle",
  "United Kingdom, Newcastle",
  "Newcastle, OK",
  "Perth, ON",
  "Hobart, IN",
  "Victoria, Canada",
  "Newcastle, South Africa",
  "Newcastle, Washington, United States",
];

describe("placeJob takes WA, SA and NT only with an Australian city in that state", () => {
  for (const [text, city, state] of [
    ["Perth, WA", "Perth", "Western Australia"],
    ["Atwell, WA 6164", "Atwell", "Western Australia"],
    ["Adelaide SA 5000", "Adelaide", "South Australia"],
    ["Darwin, NT", "Darwin", "Northern Territory"],
    ["York, WA", "York", "Western Australia"],
    ["York WA 6302", "York", "Western Australia"],
    ["Bellevue WA 6056", "Bellevue", "Western Australia"],
    ["WA - Broome - 5 Hunter Street", "Broome", "Western Australia"],
    ["New York, NY; Seattle, WA; Perth, WA", "Perth", "Western Australia"],
    ["New York, United States; Sydney, Australia", "Sydney", "New South Wales"],
    ["Tukwila, WA; Albany, WA 6330", "Albany", "Western Australia"],
    ["Sydney; United States", "Sydney", "New South Wales"],
    ["Sydney, Singapore", "Sydney", "New South Wales"],
    ["Fremantle, WA", "Fremantle", "Western Australia"],
    ["Sydney, New York", "Sydney", "New South Wales"],
    ["Sydney, ON-SITE", "Sydney", "New South Wales"],
    ["Austin, TX; Sydney, NSW", "Sydney", "New South Wales"],
    ["Sydney; London, United Kingdom", "Sydney", "New South Wales"],
    ["Australia, United States", null, null],
    ["Sydney - USA Team", "Sydney", "New South Wales"],
    ["Sydney / UK", "Sydney", "New South Wales"],
    ["London, UK / Newcastle", "Newcastle", "New South Wales"],
  ] as const) {
    it(text, () => assert.deepEqual(place(text), { city, state, country: "Australia" }));
  }

  for (const text of ["WA", "Remote, WA", "Seattle, WA", "Riyadh, SA", "Yellowknife, NT", "Auburn, WA 98002", ...OVERSEAS]) {
    it(`${text} isn't Australian`, () => assert.equal(isAustralian(text), false));
  }
});

describe("placeJob takes a city on its own only when it's big, or with Australia or a state named", () => {
  it("places Perth on its own", () => {
    assert.equal(place("Perth").state, "Western Australia");
  });

  it("leaves Ballarat on its own, and places it with Australia named", () => {
    assert.equal(isAustralian("Ballarat"), false);
    assert.deepEqual(place("Ballarat, Australia"), { city: "Ballarat", state: "Victoria", country: "Australia" });
  });
});

describe("placeJob with a board's own fields", () => {
  it("places a job by its country, state and city, without reading its text", () => {
    assert.deepEqual(placeJob([{ text: "London" }, { country: "AU", state: "NSW", city: "Sydney" }]), {
      city: "Sydney",
      state: "New South Wales",
      country: "Australia",
    });
    assert.deepEqual(placeJob([{ text: "Sydney" }, { country: "United Kingdom", city: "London" }]), {
      city: null,
      state: null,
      country: null,
    });
  });

  it("takes the first Australian place of several", () => {
    const places = [
      { country: "US", state: "CA", city: "San Francisco" },
      { country: "Australia", state: "Victoria", city: "Melbourne" },
    ];
    assert.deepEqual(placeJob(places), { city: "Melbourne", state: "Victoria", country: "Australia" });
  });

  it("reads the text for city and state when the fields give only the country", () => {
    assert.deepEqual(placeJob([{ text: "Brisbane" }, { country: "AUS" }]), { city: "Brisbane", state: "Queensland", country: "Australia" });
  });

  it("finds a small town, without its state, when the job is known to be in Australia", () => {
    assert.deepEqual(placeJob([{ text: "Mackay", country: "AU" }]), { city: "Mackay", state: null, country: "Australia" });
    assert.deepEqual(placeJob([{ text: "3 Locations", country: "AU" }]), { city: null, state: null, country: "Australia" });
  });

  it("reads the fields as text when they name no country", () => {
    assert.deepEqual(placeJob([{ state: "QLD", city: "Brisbane" }]), { city: "Brisbane", state: "Queensland", country: "Australia" });
  });
});

describe("placeJob on very long text", () => {
  it("reads a huge location quickly", () => {
    for (const text of ["Sydney NSW" + " ".repeat(100_000) + "x", "Sydney" + " ".repeat(100_000) + "NSW", "-".repeat(100_000)]) {
      const started = performance.now();
      placeJob([{ text }]);
      assert.ok(performance.now() - started < 1_000, `took ${performance.now() - started}ms for ${text.slice(0, 12)}...`);
    }
  });
});

describe("placeJob with a job listed in more places than any one country has", () => {
  const capitals = ["Ottawa", "Vienna", "Port of Spain", "Tallinn", "Canberra", "Pretoria", "Warsaw", "Bern", "Cairo", "Brussels"];
  const worldwide = Array.from({ length: 15 }, () => capitals.map((text) => ({ text }))).flat();

  it("places it by its primary location only (The Flex's London job in 145 capitals)", () => {
    assert.equal(placeJob([{ text: "London, United Kingdom" }, ...worldwide]).country, null);
    assert.equal(placeJob([{ text: "Canberra, ACT" }, ...worldwide]).country, "Australia");
  });
});

describe("textPlace's named", () => {
  it("is true only when the text names Australia, a state or territory", () => {
    assert.equal(textPlace("Sydney, Australia")?.named, true);
    assert.equal(textPlace("Angle Vale, SA 5117")?.named, true);
    assert.equal(textPlace("Brisbane, Queensland")?.named, true);
    assert.equal(textPlace("Melbourne")?.named, false);
    assert.equal(textPlace(null)?.named, undefined);
  });
});

describe("joinAddress", () => {
  it("joins the parts that hold text", () => {
    assert.equal(joinAddress("Sydney", null, " ", "NSW"), "Sydney, NSW");
    assert.equal(joinAddress(null, undefined), null);
  });
});
