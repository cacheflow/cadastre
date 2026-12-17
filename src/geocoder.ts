import { findParcelGeocodeInDb } from "./db/queries.js";
import type { ResolvedAddress } from "./types.js";
import { normalizeStreetAddress } from "./utils/normalizeAddress.js";

const CENSUS_GEOGRAPHIES_URL =
  "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress";
const CENSUS_COORDINATES_URL =
  "https://geocoding.geo.census.gov/geocoder/geographies/coordinates";
const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";

const DEFAULT_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_CACHE_ENTRIES = 500;

const NYC_BOROUGHS = new Set([
  "manhattan",
  "brooklyn",
  "queens",
  "bronx",
  "the bronx",
  "staten island",
]);

const DIRECTIONAL_TOKENS = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW"]);
const SUFFIX_TOKENS = new Set([
  "AVE", "BLVD", "CIR", "CT", "DR", "EXPY", "HWY", "LN", "PKWY",
  "PL", "RD", "SQ", "ST", "TER", "TRL", "WAY", "PASS", "LOOP", "CV", "COVE",
]);
const UNIT_TOKENS = new Set(["APT", "STE", "SUITE", "UNIT", "BLDG", "FL", "FLOOR", "RM", "LOT"]);
const ORDINAL_WORDS: Record<string, string> = {
  FIRST: "1ST",
  SECOND: "2ND",
  THIRD: "3RD",
  FOURTH: "4TH",
  FIFTH: "5TH",
  SIXTH: "6TH",
  SEVENTH: "7TH",
  EIGHTH: "8TH",
  NINTH: "9TH",
  TENTH: "10TH",
};

const US_STATES_BY_NAME: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK",
  oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

interface CensusGeographyEntry {
  GEOID?: string;
  NAME?: string;
}

interface CensusGeographiesResponse {
  result?: {
    addressMatches?: Array<{
      matchedAddress: string;
      coordinates: { x: number; y: number };
      addressComponents: {
        city?: string;
        state?: string;
        zip?: string;
      };
      geographies?: {
        Counties?: CensusGeographyEntry[];
        "Census Tracts"?: CensusGeographyEntry[];
      };
    }>;
  };
}

interface CensusCoordinatesResponse {
  result?: {
    geographies?: {
      Counties?: CensusGeographyEntry[];
      "Census Tracts"?: CensusGeographyEntry[];
    };
  };
}

interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
  address?: {
    house_number?: string;
    road?: string;
    city?: string;
    town?: string;
    village?: string;
    hamlet?: string;
    suburb?: string;
    county?: string;
    state?: string;
    "ISO3166-2-lvl4"?: string;
    postcode?: string;
  };
}

interface CacheEntry {
  value: ResolvedAddress;
  expiresAt: number;
}

const geocodeCache = new Map<string, CacheEntry>();

function normalizeCity(city: string, state: string): string {
  const trimmed = city.trim();
  if (state === "NY" && NYC_BOROUGHS.has(trimmed.toLowerCase())) {
    return "New York";
  }
  return trimmed
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function normalizeStateCode(raw?: string | null, iso?: string): string {
  if (iso) {
    const m = iso.match(/^US-([A-Z]{2})$/i);
    if (m) return m[1].toUpperCase();
  }
  if (!raw) return "";
  const trimmed = raw.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return US_STATES_BY_NAME[trimmed.toLowerCase()] ?? "";
}

function parseInputAddressParts(address: string): {
  streetLine: string;
  city?: string;
  state?: string;
  zip?: string;
} {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  const streetLine = normalizeStreetAddress(parts[0] ?? address) ?? "";

  let city: string | undefined;
  let state: string | undefined;
  let zip: string | undefined;

  const zipMatch = address.match(/\b(\d{5})(?:-\d{4})?\b/);
  if (zipMatch) zip = zipMatch[1];

  if (parts.length >= 2) {
    const tail = parts.slice(1).join(", ");
    const stateMatch = tail.match(/\b([A-Za-z]{2})\b(?:\s+\d{5}(?:-\d{4})?)?$/);
    if (stateMatch) {
      const candidate = stateMatch[1].toUpperCase();
      if (Object.values(US_STATES_BY_NAME).includes(candidate)) {
        state = candidate;
      }
    }
    if (!state) {
      for (const [name, code] of Object.entries(US_STATES_BY_NAME)) {
        if (new RegExp(`\\b${name}\\b`, "i").test(tail)) {
          state = code;
          break;
        }
      }
    }

    const cityPart = parts[1]
      .replace(/\b\d{5}(?:-\d{4})?\b/g, "")
      .replace(state ? new RegExp(`\\b${state}\\b`, "i") : /$^/, "")
      .trim();
    if (cityPart) city = cityPart;
  }

  return { streetLine, city, state, zip };
}

function extractStreetSignature(streetRaw: string): {
  houseNumber: string | null;
  coreTokens: string[];
} {
  const normalized = normalizeStreetAddress(streetRaw) ?? "";
  const rawTokens = normalized
    .replace(/#.*$/, "")
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  const tokens: string[] = [];
  for (const tok of rawTokens) {
    if (UNIT_TOKENS.has(tok)) break;
    tokens.push(ORDINAL_WORDS[tok] ?? tok);
  }

  let houseNumber: string | null = null;
  if (tokens.length > 0 && /^\d+[A-Z]?$/.test(tokens[0])) {
    houseNumber = tokens.shift()!;
  }

  // Strip leading/trailing directionals and trailing street suffix
  while (tokens.length > 1 && DIRECTIONAL_TOKENS.has(tokens[0])) {
    tokens.shift();
  }
  while (tokens.length > 1 && DIRECTIONAL_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  if (tokens.length > 1 && SUFFIX_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  while (tokens.length > 1 && DIRECTIONAL_TOKENS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  return { houseNumber, coreTokens: tokens };
}

/**
 * Guards against silent fuzzy street-name substitutions (e.g. Census matching
 * "115 Colony Crossing Way" onto "115 COLONY PL").
 */
export function isStreetMatchPlausible(
  inputAddress: string,
  matchedStreet: string,
): boolean {
  const inputSig = extractStreetSignature(inputAddress);
  const matchSig = extractStreetSignature(matchedStreet);

  if (inputSig.houseNumber && matchSig.houseNumber) {
    if (inputSig.houseNumber !== matchSig.houseNumber) return false;
  }
  if (inputSig.coreTokens.length === 0 || matchSig.coreTokens.length === 0) {
    return true;
  }

  return inputSig.coreTokens.join(" ") === matchSig.coreTokens.join(" ");
}

function makeSignal(parentSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  return parentSignal
    ? AbortSignal.any([parentSignal, timeoutSignal])
    : timeoutSignal;
}

async function enrichCensusGeography(
  lat: number,
  lng: number,
  parentSignal?: AbortSignal,
): Promise<{ county?: string; countyFips?: string; censusTract?: string }> {
  try {
    const url = new URL(CENSUS_COORDINATES_URL);
    url.searchParams.set("x", String(lng));
    url.searchParams.set("y", String(lat));
    url.searchParams.set("benchmark", "Public_AR_Current");
    url.searchParams.set("vintage", "Current_Current");
    url.searchParams.set("format", "json");

    const res = await fetch(url, {
      signal: makeSignal(parentSignal),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return {};
    const data = (await res.json()) as CensusCoordinatesResponse;
    const countyObj = data.result?.geographies?.Counties?.[0];
    const tractObj = data.result?.geographies?.["Census Tracts"]?.[0];
    return {
      county: countyObj?.NAME,
      countyFips: countyObj?.GEOID,
      censusTract: tractObj?.GEOID,
    };
  } catch {
    return {};
  }
}

async function tryCensusGeocode(
  address: string,
  parentSignal?: AbortSignal,
): Promise<ResolvedAddress | null> {
  const url = new URL(CENSUS_GEOGRAPHIES_URL);
  url.searchParams.set("address", address);
  url.searchParams.set("benchmark", "Public_AR_Current");
  url.searchParams.set("vintage", "Current_Current");
  url.searchParams.set("format", "json");

  const res = await fetch(url, {
    signal: makeSignal(parentSignal),
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    throw new Error(`US Census Geocoder HTTP ${res.status}`);
  }

  const data = (await res.json()) as CensusGeographiesResponse;
  const matches = data.result?.addressMatches ?? [];
  const match = matches.find((m) => isStreetMatchPlausible(address, m.matchedAddress));
  if (!match) return null;

  const state = (match.addressComponents.state ?? "").trim().toUpperCase();
  const city = normalizeCity(match.addressComponents.city ?? "", state);
  const countyObj = match.geographies?.Counties?.[0];
  const tractObj = match.geographies?.["Census Tracts"]?.[0];

  return {
    input: address,
    normalized: match.matchedAddress,
    city,
    state,
    zip: match.addressComponents.zip || undefined,
    county: countyObj?.NAME,
    countyFips: countyObj?.GEOID,
    censusTract: tractObj?.GEOID,
    lat: match.coordinates.y,
    lng: match.coordinates.x,
    provider: "us_census",
  };
}

async function tryLocalParcelGeocode(
  address: string,
  parentSignal?: AbortSignal,
): Promise<ResolvedAddress | null> {
  const parsed = parseInputAddressParts(address);
  if (!parsed.streetLine) return null;

  let hit;
  try {
    hit = await findParcelGeocodeInDb(parsed);
  } catch {
    return null;
  }
  if (!hit) return null;

  const state = (hit.state ?? parsed.state ?? "").trim().toUpperCase();
  const city = normalizeCity(hit.city ?? parsed.city ?? "", state);
  const zip = hit.zip?.trim().slice(0, 5) || parsed.zip;
  const geo = await enrichCensusGeography(hit.lat, hit.lng, parentSignal);

  const normalized = [hit.normalizedAddress, city.toUpperCase(), state, zip]
    .filter(Boolean)
    .join(", ");

  return {
    input: address,
    normalized,
    city,
    state,
    zip,
    county: geo.county,
    countyFips: geo.countyFips,
    censusTract: geo.censusTract,
    lat: hit.lat,
    lng: hit.lng,
    provider: "local_parcel",
  };
}

async function tryNominatimGeocode(
  address: string,
  parentSignal?: AbortSignal,
): Promise<ResolvedAddress | null> {
  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set("q", address);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("limit", "5");

  const res = await fetch(url, {
    signal: makeSignal(parentSignal),
    headers: {
      Accept: "application/json",
      "User-Agent": "cadastre/0.1 (keyless US civic lookup)",
    },
  });
  if (!res.ok) return null;

  const results = (await res.json()) as NominatimResult[];
  const parsedInput = parseInputAddressParts(address);

  const match = results.find((r) => {
    const road = r.address?.road;
    if (!road) return false;
    const candidateStreet = [r.address?.house_number, road].filter(Boolean).join(" ");
    if (!isStreetMatchPlausible(address, candidateStreet)) return false;

    if (parsedInput.state) {
      const candidateState = normalizeStateCode(
        r.address?.state,
        r.address?.["ISO3166-2-lvl4"],
      );
      if (candidateState && candidateState !== parsedInput.state) return false;
    }
    return true;
  });

  if (!match) return null;

  const lat = Number(match.lat);
  const lng = Number(match.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const state = normalizeStateCode(
    match.address?.state,
    match.address?.["ISO3166-2-lvl4"],
  );
  const rawCity =
    match.address?.city ??
    match.address?.town ??
    match.address?.village ??
    match.address?.hamlet ??
    match.address?.suburb ??
    parsedInput.city ??
    "";
  const city = normalizeCity(rawCity, state);
  const zip = match.address?.postcode?.trim().slice(0, 5) || parsedInput.zip;
  const houseNumber =
    match.address?.house_number ?? extractStreetSignature(address).houseNumber;
  const streetLine =
    normalizeStreetAddress(
      [houseNumber, match.address?.road].filter(Boolean).join(" "),
    ) ?? parsedInput.streetLine;

  const geo = await enrichCensusGeography(lat, lng, parentSignal);

  const normalized = [streetLine, city.toUpperCase(), state, zip]
    .filter(Boolean)
    .join(", ");

  return {
    input: address,
    normalized,
    city,
    state,
    zip,
    county: geo.county ?? match.address?.county,
    countyFips: geo.countyFips,
    censusTract: geo.censusTract,
    lat,
    lng,
    provider: "nominatim",
  };
}

function getCached(key: string): ResolvedAddress | undefined {
  const entry = geocodeCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    geocodeCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCached(key: string, value: ResolvedAddress): void {
  if (geocodeCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = geocodeCache.keys().next().value;
    if (oldestKey !== undefined) geocodeCache.delete(oldestKey);
  }
  geocodeCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * Resolves a US street address using a keyless fallback chain:
 * 1. US Census Geocoder (verified against street-name fuzzy mismatches)
 * 2. Local Supabase parcels centroid (exact numbered street match in loaded counties)
 * 3. OpenStreetMap Nominatim + Census coordinate geography enrichment
 */
export async function geocodeAddress(
  address: string,
  parentSignal?: AbortSignal,
): Promise<ResolvedAddress> {
  const cacheKey = address.trim().toLowerCase().replace(/\s+/g, " ");
  const cached = getCached(cacheKey);
  if (cached) {
    return { ...cached, input: address };
  }

  let censusErr: unknown;
  try {
    const census = await tryCensusGeocode(address, parentSignal);
    if (census) {
      setCached(cacheKey, census);
      return census;
    }
  } catch (err) {
    censusErr = err;
  }

  const localParcel = await tryLocalParcelGeocode(address, parentSignal);
  if (localParcel) {
    setCached(cacheKey, localParcel);
    return localParcel;
  }

  const nominatim = await tryNominatimGeocode(address, parentSignal);
  if (nominatim) {
    setCached(cacheKey, nominatim);
    return nominatim;
  }

  if (censusErr instanceof Error) {
    throw new Error(
      `No geocoding match found for address "${address}" (US Census error: ${censusErr.message})`,
    );
  }
  throw new Error(`No verified geocoding match found for address: "${address}"`);
}
