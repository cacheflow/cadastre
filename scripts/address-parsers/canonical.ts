/**
 * Parser-neutral canonical form used to score every parser the same way.
 * Each parser's street output is reduced to its "core" name: no house number,
 * no unit, no leading/trailing directional, no trailing street type.
 */

export interface CommonParse {
  number: string | null;
  streetCore: string;
  city: string | null;
  state: string | null;
  zip: string | null;
}

export const FIELDS = ["number", "streetCore", "city", "state", "zip"] as const;
export type Field = (typeof FIELDS)[number];

const DIRS: Record<string, string> = {
  N: "N", S: "S", E: "E", W: "W", NE: "NE", NW: "NW", SE: "SE", SW: "SW",
  NORTH: "N", SOUTH: "S", EAST: "E", WEST: "W",
  NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW",
};

// USPS Publication 28 suffixes common in the Jackson metro (full + abbreviated).
const TYPES: Record<string, string> = {
  ALLEY: "ALY", ALY: "ALY", AVENUE: "AVE", AVE: "AVE", AV: "AVE",
  BEND: "BND", BND: "BND", BOULEVARD: "BLVD", BLVD: "BLVD", BV: "BLVD",
  BYPASS: "BYP", BYP: "BYP", CIRCLE: "CIR", CIR: "CIR", COURT: "CT", CT: "CT",
  COVE: "CV", CV: "CV", CROSSING: "XING", XING: "XING", DRIVE: "DR", DR: "DR",
  EXPRESSWAY: "EXPY", EXPY: "EXPY", EXTENSION: "EXT", EXT: "EXT",
  FREEWAY: "FWY", FWY: "FWY", HIGHWAY: "HWY", HWY: "HWY", LANE: "LN", LN: "LN",
  LOOP: "LOOP", PARKWAY: "PKWY", PKWY: "PKWY", PASS: "PASS", PATH: "PATH",
  PIKE: "PIKE", PLACE: "PL", PL: "PL", PLAZA: "PLZ", PLZ: "PLZ",
  POINT: "PT", PT: "PT", ROAD: "RD", RD: "RD", ROW: "ROW", RUN: "RUN",
  SQUARE: "SQ", SQ: "SQ", STREET: "ST", ST: "ST", TERRACE: "TER", TER: "TER",
  TRACE: "TRCE", TRCE: "TRCE", TRAIL: "TRL", TRL: "TRL", WAY: "WAY", WY: "WAY",
};

const UNITS = new Set([
  "APT", "APARTMENT", "STE", "SUITE", "UNIT", "BLDG", "FL", "FLOOR", "RM", "LOT", "#",
]);

const ORDINALS: Record<string, string> = {
  FIRST: "1ST", SECOND: "2ND", THIRD: "3RD", FOURTH: "4TH", FIFTH: "5TH",
  SIXTH: "6TH", SEVENTH: "7TH", EIGHTH: "8TH", NINTH: "9TH", TENTH: "10TH",
};

const STATES: Record<string, string> = Object.fromEntries(
  (
    "AL:ALABAMA,AK:ALASKA,AZ:ARIZONA,AR:ARKANSAS,CA:CALIFORNIA,CO:COLORADO," +
    "CT:CONNECTICUT,DE:DELAWARE,DC:DISTRICT OF COLUMBIA,FL:FLORIDA,GA:GEORGIA," +
    "HI:HAWAII,ID:IDAHO,IL:ILLINOIS,IN:INDIANA,IA:IOWA,KS:KANSAS,KY:KENTUCKY," +
    "LA:LOUISIANA,ME:MAINE,MD:MARYLAND,MA:MASSACHUSETTS,MI:MICHIGAN,MN:MINNESOTA," +
    "MS:MISSISSIPPI,MO:MISSOURI,MT:MONTANA,NE:NEBRASKA,NV:NEVADA,NH:NEW HAMPSHIRE," +
    "NJ:NEW JERSEY,NM:NEW MEXICO,NY:NEW YORK,NC:NORTH CAROLINA,ND:NORTH DAKOTA," +
    "OH:OHIO,OK:OKLAHOMA,OR:OREGON,PA:PENNSYLVANIA,RI:RHODE ISLAND," +
    "SC:SOUTH CAROLINA,SD:SOUTH DAKOTA,TN:TENNESSEE,TX:TEXAS,UT:UTAH,VT:VERMONT," +
    "VA:VIRGINIA,WA:WASHINGTON,WV:WEST VIRGINIA,WI:WISCONSIN,WY:WYOMING"
  )
    .split(",")
    .flatMap((pair) => {
      const [code, name] = pair.split(":");
      return [[code, code], [name, code]];
    }),
);

export function canonicalStreetCore(street: string | null | undefined): string {
  if (!street) return "";
  let t = street
    .toUpperCase()
    .replace(/[.,]/g, "")
    .replace(/#/g, " # ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

  const unitAt = t.findIndex((tok) => UNITS.has(tok));
  if (unitAt > 0) t = t.slice(0, unitAt);

  t = t.map((tok) => (tok === "HIGHWAY" ? "HWY" : (ORDINALS[tok] ?? tok)));

  // Leading directional only if something besides a street type would remain.
  if (t.length > 2 && DIRS[t[0]]) t.shift();
  if (t.length > 1 && DIRS[t[t.length - 1]]) t.pop();
  if (t.length > 1 && TYPES[t[t.length - 1]]) t.pop();
  if (t.length > 1 && DIRS[t[t.length - 1]]) t.pop();

  return t.join(" ");
}

/** "863 1/2" -> "863", "5923/5939" -> "5923", "12B" -> "12B". */
export function numberKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().toUpperCase().match(/^\d+[A-Z]?(?![\d/])/) ??
    raw.trim().match(/^\d+/);
  return m ? m[0] : null;
}

export function canonicalState(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return STATES[raw.trim().toUpperCase()] ?? null;
}

export function canonicalCity(raw: string | null | undefined): string | null {
  const c = raw?.replace(/\s+/g, " ").trim().toUpperCase();
  return c ? c : null;
}

export function canonicalZip(raw: string | null | undefined): string | null {
  const m = raw?.match(/\d{5}/);
  return m ? m[0] : null;
}

/** Ground truth derived from a county SITEADD like "863   1/2 CARVER ST". */
export function expectedFromCounty(siteAddress: string, zip: string | null): CommonParse {
  const tokens = siteAddress.trim().split(/\s+/);
  let number: string | null = null;
  if (/^\d/.test(tokens[0] ?? "")) {
    number = numberKey(tokens.shift());
    if (/^\d+\/\d+$/.test(tokens[0] ?? "")) tokens.shift(); // "1/2"
  }
  return {
    number,
    streetCore: canonicalStreetCore(tokens.join(" ")),
    city: "JACKSON",
    state: "MS",
    zip,
  };
}
