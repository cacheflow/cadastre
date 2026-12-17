import type {
  FloodRiskLevel,
  FloodRiskSummary,
  ResolvedAddress,
} from "../types.js";

const FEMA_NFHL_LAYER_28_QUERY_URL =
  "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query";
const DEFAULT_TIMEOUT_MS = 8_000;
const SOURCE_LABEL =
  "FEMA National Flood Hazard Layer (NFHL) S_Fld_Haz_Ar (Layer 28)";

interface FemaFeatureAttributes {
  FLD_ZONE?: string | null;
  ZONE_SUBTY?: string | null;
  SFHA_TF?: string | null;
  STATIC_BFE?: number | null;
  V_DATUM?: string | null;
  DFIRM_ID?: string | null;
}

interface ArcGisQueryResponse {
  error?: { code?: number; message?: string };
  features?: Array<{ attributes?: FemaFeatureAttributes }>;
}

function classifyFloodRisk(
  zone: string,
  subtype: string | undefined,
  highRiskSfha: boolean,
): { riskLevel: FloodRiskLevel; summary: string } {
  const upperZone = zone.toUpperCase();
  const upperSub = (subtype ?? "").toUpperCase();

  if (highRiskSfha || upperZone.startsWith("A") || upperZone.startsWith("V")) {
    const coastalNote = upperZone.startsWith("V")
      ? " with coastal storm wave velocity hazard"
      : "";
    const floodwayNote = upperSub.includes("FLOODWAY")
      ? " (regulatory floodway)"
      : "";
    return {
      riskLevel: "high",
      summary: `High-risk Special Flood Hazard Area (Zone ${upperZone}${floodwayNote}${coastalNote}, 1% annual chance / 100-year floodplain). Flood insurance is typically mandatory for federally backed mortgages.`,
    };
  }
  
  const moderateRiskZones = upperZone === "B" || upperZone === "X";
  
  if (moderateRiskZones &&
      (upperSub.includes("0.2 PCT") ||
        upperSub.includes("500") ||
        upperSub.includes("LEVEE") ||
        upperSub.includes("REDUCED"))
  ) {
    return {
      riskLevel: "moderate",
      summary: `Moderate flood hazard area (Zone ${upperZone}${subtype ? ` — ${subtype}` : ""}; typically 0.2% annual chance / 500-year floodplain or levee-protected). Outside the mandatory SFHA.`,
    };
  }

  if (upperZone === "X" || upperZone === "C") {
    return {
      riskLevel: "minimal",
      summary: `Minimal flood hazard area (Zone ${upperZone}). Outside both the 1% and 0.2% annual chance floodplains; flood insurance is not federally mandated.`,
    };
  }

  if (upperZone === "D") {
    return {
      riskLevel: "undetermined",
      summary:
        "Undetermined flood hazard (Zone D). No FEMA flood hazard analysis has been completed for this area, though flooding is possible.",
    };
  }

  return {
    riskLevel: "undetermined",
    summary: `FEMA flood zone ${upperZone}${subtype ? ` (${subtype})` : ""}.`,
  };
}

/**
 * Queries FEMA's public keyless NFHL ArcGIS REST service (Layer 28: S_Fld_Haz_Ar)
 * for the flood zone intersecting the address's WGS84 (lng, lat) coordinates.
 */
export async function fetchFloodRisk(
  addr: ResolvedAddress,
  parentSignal?: AbortSignal,
): Promise<FloodRiskSummary> {
  const url = new URL(FEMA_NFHL_LAYER_28_QUERY_URL);
  url.searchParams.set("geometry", `${addr.lng},${addr.lat}`);
  url.searchParams.set("geometryType", "esriGeometryPoint");
  url.searchParams.set("inSR", "4326");
  url.searchParams.set("spatialRel", "esriSpatialRelIntersects");
  url.searchParams.set(
    "outFields",
    "FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE,V_DATUM,DFIRM_ID",
  );
  url.searchParams.set("returnGeometry", "false");
  url.searchParams.set("f", "json");

  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, timeoutSignal])
    : timeoutSignal;

  const res = await fetch(url, {
    signal,
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    throw new Error(`FEMA NFHL HTTP ${res.status}`);
  }

  const data = (await res.json()) as ArcGisQueryResponse;
  if (data.error) {
    throw new Error(
      `FEMA NFHL ArcGIS error (${data.error.code ?? "unknown"}): ${data.error.message ?? "Query failed"}`,
    );
  }

  const attrs = data.features?.[0]?.attributes;
  if (!attrs?.FLD_ZONE) {
    return {
      zone: "UNMAPPED",
      highRiskSfha: false,
      riskLevel: "unmapped",
      summary:
        "No FEMA NFHL digital flood hazard polygon covers this location (unmapped or paper-only FIRM area).",
      source: SOURCE_LABEL,
    };
  }

  const zone = attrs.FLD_ZONE.trim();
  const zoneSubtype = attrs.ZONE_SUBTY?.trim() || undefined;
  const highRiskSfha = attrs.SFHA_TF?.trim().toUpperCase() === "T";
  const { riskLevel, summary } = classifyFloodRisk(
    zone,
    zoneSubtype,
    highRiskSfha,
  );

  // FEMA uses -9999 as a sentinel for "not applicable" on STATIC_BFE
  const baseFloodElevationFt =
    typeof attrs.STATIC_BFE === "number" &&
    Number.isFinite(attrs.STATIC_BFE) &&
    attrs.STATIC_BFE > -9000
      ? attrs.STATIC_BFE
      : undefined;

  const rawDatum = attrs.V_DATUM?.trim();
  const verticalDatum =
    rawDatum && rawDatum.toUpperCase() !== "NP" ? rawDatum : undefined;

  return {
    zone,
    zoneSubtype,
    highRiskSfha,
    riskLevel,
    summary,
    baseFloodElevationFt,
    verticalDatum,
    dfirmId: attrs.DFIRM_ID?.trim() || undefined,
    source: SOURCE_LABEL,
  };
}
