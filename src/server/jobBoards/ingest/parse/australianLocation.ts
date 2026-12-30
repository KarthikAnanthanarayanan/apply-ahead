// Works out whether a job is in Australia, and its city and state.
import { createRequire } from "node:module";
import countries from "i18n-iso-countries";

export const STATE_NAMES = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  ACT: "Australian Capital Territory",
  NT: "Northern Territory",
} as const;
const STATE_CODES: Record<string, string> = Object.fromEntries(Object.entries(STATE_NAMES).map(([code, name]) => [name, code])); // opposite of above

// Return a nice string based on the loc we input
export function jobLocation(city: string | null, state: string | null, remote: boolean): string | null {
  const town = city?.trim() || null;
  const region = state?.trim() || null;
  if (town && region && town !== region) return `${town} ${STATE_CODES[region] ?? region}`;
  return town ?? region ?? (remote ? "Remote (Australia)" : null);
}

const MAX_LISTED_PLACES = 50;

type Place = { text?: string | null; country?: string | null; state?: string | null; city?: string | null };

//   [{ text: "Sydney, NSW" }]
//   [{ country: "AU", state: "New South Wales", city: "Sydney" }]
export function placeJob(places: Place[]): { city: string | null; state: string | null; country: "Australia" | null } {
  const listed = places.length > MAX_LISTED_PLACES ? places.slice(0, 1) : places;
  const withCountry = places.filter((place) => place.country && countryCode(place.country) !== undefined);
  if (withCountry.length > 0) {
    const australian = withCountry.find((place) => countryCode(place.country!) === "AU");
    if (!australian) return { city: null, state: null, country: null };
    const fieldState = australian.state ? (statesByName.get(australian.state.trim().toLowerCase())?.name ?? null) : null;
    const fieldCity = australian.city?.trim() || null;
    const found = fieldState || fieldCity ? null : listed.map((place) => textPlace(place.text ?? null)).find(Boolean);
    const known = fieldState ?? fieldCity ?? found?.city ?? found?.state;
    // "Mackay" is too small to place on its own, but "Mackay, Australia" gives Mackay
    const suburb = known ? null : listed.map((place) => textPlace(`${place.text ?? ""}, Australia`)?.city).find(Boolean);
    return { city: fieldCity ?? found?.city ?? suburb ?? null, state: fieldState ?? found?.state ?? null, country: "Australia" };
  }
  const found = listed.map((place) => textPlace(place.text ?? joinAddress(place.country, place.state, place.city))).find(Boolean);
  return found ? { city: found.city, state: found.state, country: "Australia" } : { city: null, state: null, country: null };
}

export function joinAddress(...parts: unknown[]): string | null {
  return parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").join(", ") || null;
}

// looks up country code given text
function countryCode(country: string): string | undefined {
  const name = country.trim();
  if (/^[A-Za-z]{3}$/.test(name)) return countries.alpha3ToAlpha2(name.toUpperCase());
  if (/^[A-Za-z]{2}$/.test(name)) return countries.isValid(name.toUpperCase()) ? name.toUpperCase() : undefined;
  return countries.getAlpha2Code(name, "en");
}

// Australian when it names Australia, a state or a big city; WA, SA and NT count only with one of their cities.
export function textPlace(text: string | null) {
  // "Sydney, New South Wales 2000"
  if (!text) return null;
  const words = text
    .replace(OVERSEAS_REGION, " ")
    .toLowerCase()
    .replace(OVERSEAS, " ")
    .split(/[^\p{L}']+/u); // ["sydney", "new", "south", "wales", ""]
  let state: State | undefined; // { name: "New South Wales", adminCode: "02" }
  const sharedCodes: State[] = []; // [{ name: "Western Australia", adminCode: "08" }]
  const cities: City[] = []; // [{ name: "Sydney", adminCode: "02", population: 4627345 }]
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(MAX_PLACE_WORDS, words.length - i); n >= 1; n--) {
      const key = words.slice(i, i + n).join(" ");
      const stateMatch = statesByName.get(key);
      const cityMatch = australianCities.get(key);
      if (stateMatch && SHARED_CODES.has(key)) sharedCodes.push(stateMatch);
      else if (stateMatch) state ??= stateMatch;
      else if (cityMatch) cities.push(...cityMatch);
      else continue;
      i += n - 1;
      break;
    }
  }
  state ??= sharedCodes.find((shared) => cities.some((city) => city.adminCode === shared.adminCode)); // CITY WILL HAVE ADMINCODE BELONGING TO THE SDTATR IT IS IN AND THUS WE CAN EQUAL IT
  const named = words.includes("australia") || state !== undefined;
  if (sharedCodes.length > 0 && !named) return null;
  const city = state // take the first city thats in this state and listed in TEXT OR just take the first city if state wasn't named
    ? cities.find((c) => c.adminCode === state.adminCode)
    : cities.find((c) => named || c.population >= BIG_CITY_POPULATION);
  if (!named && !city) return null;
  return { city: city?.name ?? null, state: (state ?? (city && statesByAdminCode.get(city.adminCode)))?.name ?? null, named };
}

const MAX_PLACE_WORDS = 4;
const BIG_CITY_POPULATION = 200_000; // Sydney ... Hobart: Australian on their own
const SHARED_CODES = new Set(["wa", "sa", "nt"]); // also Washington, Saudi Arabia, the Northwest Territories
const OVERSEAS = new RegExp(
  [
    "new\\W+york",
    "(newcastle|seattle|bellevue|redmond|kirkland|renton|everett|tacoma|spokane|olympia|vancouver)\\W+wa\\b(?!\\W+(6\\d{3}\\b|aus))",
    "(london|tx)\\W+victoria",
    "victoria\\W+(london|seychelles|island)",
    "(uk|united kingdom)[^\\w;|]+newcastle",
    "newcastle\\W+(upon|under|tyne|de|delaware|northern ireland|kwazulu)",
    "perth\\W+(amboy|perthshire|and kinross)",
    "(sydney|melbourne|brisbane|perth|adelaide|hobart|newcastle|gold coast|victoria)[^\\w;|]+(ca|california|fl|florida|tx|texas|indiana|bc|british columbia|ns|nova scotia|ontario|canada|united states|united kingdom|gb|england|scotland|ireland|derbyshire|staffordshire|south africa|ghana)",
  ]
    .map((place) => `\\b${place}\\b`)
    .join("|"),
  "g",
);

// DATA THAT IS REQUIRED TO COMPARE AND GET THE ABOVE

interface State {
  name: string; // "New South Wales"
  adminCode: string; // GeoNames state code, e.g. "02"
}

interface City {
  name: string;
  adminCode: string;
  population: number;
}

const require = createRequire(import.meta.url);

const overseasRegions = [
  ...["US", "CA"]
    .flatMap((country) => require(`iso3166-2-db/regions/${country}/en.json`) as { name: string; iso: string }[])
    .flatMap((row) => [row.name, row.iso]),
  ...Object.values(countries.getNames("en", { select: "all" })).flat(),
].filter((name) => !/^(Australia|Singapore|Hong Kong|New Zealand|WA|NT|New York)$/.test(name));
// Matches a place with its overseas region: "Newcastle, OK" or "Victoria, Canada"
const OVERSEAS_REGION = new RegExp(`\\b(?:(?!Australia)[^,;|/]){1,40},\\s*(?:${overseasRegions.join("|")})(?![\\w-])`, "g");

const statesByName = new Map<string, State>(); // "nsw" / "new south wales" -> New South Wales
const statesByAdminCode = new Map<string, State>();
for (const row of require("iso3166-2-db/regions/AU/en.json") as { name: string; iso: string; admin: string }[]) {
  const state = { name: row.name, adminCode: row.admin };
  statesByName.set(row.name.toLowerCase(), state);
  statesByName.set(row.iso.toLowerCase(), state);
  statesByAdminCode.set(row.admin, state);
}

const australianCities = new Map<string, City[]>(); // "perth" -> [Perth WA, Perth TAS]
for (const city of require("all-the-cities") as (City & { country: string })[]) {
  if (city.country === "AU")
    australianCities.set(city.name.toLowerCase(), [...(australianCities.get(city.name.toLowerCase()) ?? []), city]);
}
