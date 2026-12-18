import type { CommonParse } from "./canonical.js";

/**
 * Hand-labeled cases. `expected` is in canonical form (see canonical.ts):
 * streetCore has no number, unit, leading/trailing directional or trailing type;
 * HIGHWAY is written HWY.
 */
export interface GoldenCase {
  input: string;
  expected: CommonParse;
  note?: string;
}

const jx = (number: string | null, streetCore: string, zip: string | null = null): CommonParse => ({
  number, streetCore, city: "JACKSON", state: "MS", zip,
});

export const GOLDEN: GoldenCase[] = [
  // Plain county-style addresses
  { input: "833 JOHNNIE WHITE LN, Jackson, MS 39203", expected: jx("833", "JOHNNIE WHITE", "39203") },
  { input: "4400 Old Canton Rd, Jackson, MS 39211", expected: jx("4400", "OLD CANTON", "39211") },
  { input: "2700 Medgar Evers Blvd, Jackson, MS 39213", expected: jx("2700", "MEDGAR EVERS", "39213") },
  { input: "1101 Lakeland Dr, Jackson, MS 39216", expected: jx("1101", "LAKELAND", "39216") },

  // Directionals
  { input: "435 S PRENTISS ST, Jackson, MS 39203", expected: jx("435", "PRENTISS", "39203") },
  { input: "500 E Fortification St, Jackson, MS 39202", expected: jx("500", "FORTIFICATION", "39202") },
  { input: "1500 E County Line Rd, Jackson, MS 39211", expected: jx("1500", "COUNTY LINE", "39211") },
  { input: "120 N WEST ST, Jackson, MS 39201", expected: jx("120", "WEST", "39201"), note: "WEST is the name, N is the directional" },
  { input: "905 north west street, jackson, ms", expected: jx("905", "WEST"), note: "same trap, spelled out, no zip" },

  // Highways and words that look like types
  { input: "4560 W HIGHWAY 80, Jackson, MS 39209", expected: jx("4560", "HWY 80", "39209") },
  { input: "3801 S HIGHWAY 55, Jackson, MS 39212", expected: jx("3801", "HWY 55", "39212") },
  { input: "2155 Hwy 18, Jackson, MS 39209", expected: jx("2155", "HWY 18", "39209") },
  { input: "4736 KINGS HWY, Jackson, MS 39206", expected: jx("4736", "KINGS", "39206") },
  { input: "HIGHWAY DR, Jackson, MS 39204", expected: jx(null, "HWY", "39204"), note: "Highway is the name, Dr is the type" },

  // City name inside the street
  { input: "100 Jackson St, Jackson, MS 39201", expected: jx("100", "JACKSON", "39201") },

  // Units
  { input: "200 S Lamar St Ste 100, Jackson, MS 39201", expected: jx("200", "LAMAR", "39201") },
  { input: "1100 Robinson St #4, Jackson, MS 39203", expected: jx("1100", "ROBINSON", "39203") },
  { input: "3000 Ridgewood Rd Unit 12B, Jackson, MS 39216", expected: jx("3000", "RIDGEWOOD", "39216") },

  // Odd house numbers and punctuation
  { input: "863 1/2 CARVER ST, Jackson, MS 39203", expected: jx("863", "CARVER", "39203") },
  { input: "5923/5939 CLINTON BLVD, Jackson, MS 39209", expected: jx("5923", "CLINTON", "39209"), note: "address range; take the first" },
  { input: "1031 A.M.E LOGAN ST, Jackson, MS 39203", expected: jx("1031", "AME LOGAN", "39203") },
  { input: "1100 John R. Lynch St, Jackson, MS 39203", expected: jx("1100", "JOHN R LYNCH", "39203") },
  { input: "214 Fifth Ave, Jackson, MS 39203", expected: jx("214", "5TH", "39203") },

  // Formatting variants a person would type
  { input: "4400 Old Canton Road Jackson MS 39211", expected: jx("4400", "OLD CANTON", "39211"), note: "no commas" },
  { input: "123 north state street apt 4 jackson ms 39201", expected: jx("123", "STATE", "39201"), note: "lowercase, no commas, unit" },
  { input: "905 N West St, Jackson MS 39202", expected: jx("905", "WEST", "39202"), note: "no comma before state" },
  { input: "1300 Riverside Dr, Jackson, Mississippi 39202", expected: jx("1300", "RIVERSIDE", "39202"), note: "state spelled out" },
  { input: "135 S Commerce St, Jackson, MS 39201-3301", expected: jx("135", "COMMERCE", "39201"), note: "ZIP+4" },

  // No house number
  { input: "LAKELAND DR, Jackson, MS 39216", expected: jx(null, "LAKELAND", "39216") },

  // Outside Jackson
  {
    input: "115 Colony Crossing Way Apt 4, Madison, MS 39110",
    expected: { number: "115", streetCore: "COLONY XING", city: "MADISON", state: "MS", zip: "39110" },
    note: "the Census fuzzy-match case from geocoder.ts",
  },
];
