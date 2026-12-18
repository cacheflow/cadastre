const DIRECTIONALS: Record<string, string> = {
  NORTH: "N",
  SOUTH: "S",
  EAST: "E",
  WEST: "W",
  NORTHEAST: "NE",
  NORTHWEST: "NW",
  SOUTHEAST: "SE",
  SOUTHWEST: "SW",
};

const STREET_SUFFIXES: Record<string, string> = {
  AVENUE: "AVE",
  BOULEVARD: "BLVD",
  CIRCLE: "CIR",
  COURT: "CT",
  DRIVE: "DR",
  EXPRESSWAY: "EXPY",
  HIGHWAY: "HWY",
  LANE: "LN",
  PARKWAY: "PKWY",
  PLACE: "PL",
  ROAD: "RD",
  SQUARE: "SQ",
  STREET: "ST",
  TERRACE: "TER",
  TRAIL: "TRL",
  WAY: "WAY",
};

/**
 * Normalizes a US street line for deterministic equality matching across
 * Census Geocoder, MARIS parcels, and MSDH facilities
 * (e.g. "4325 Industrial Drive, Jackson, MS" -> "4325 INDUSTRIAL DR").
 */
export function normalizeStreetAddress(
  raw: string | null | undefined,
): string | null {
  if (!raw) {
    return null;
  }
  const streetPart = raw.split(",")[0] ?? "";
  const tokens = streetPart
    .toUpperCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

  if (tokens.length === 0) {
    return null;
  }

  const normalized = tokens.map((tok, idx) => {
    if (idx > 0 && DIRECTIONALS[tok]) {
      return DIRECTIONALS[tok];
    }
    if (idx === tokens.length - 1 && STREET_SUFFIXES[tok]) {
      return STREET_SUFFIXES[tok];
    }
    return tok;
  });

  return normalized.join(" ");
}
