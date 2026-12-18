import type {
  ResolvedAddress,
  WaterSystemSummary,
  WaterViolationSummary,
} from "../types.js";

const EPA_EFSERVICE_BASE = "https://data.epa.gov/efservice";
const DEFAULT_TIMEOUT_MS = 8_000;
const SOURCE_LABEL =
  "EPA Envirofacts SDWIS (Safe Drinking Water Information System)";

interface EpaWaterSystemRow {
  pwsid?: string;
  pws_name?: string;
  gw_sw_code?: string;
  primary_source_code?: string;
  population_served_count?: number;
  service_connections_count?: number;
}

interface EpaViolationRow {
  violation_id?: string;
  violation_category_code?: string;
  violation_code?: string;
  contaminant_code?: string;
  compliance_status_code?: string;
  compl_per_begin_date?: string | null;
  compl_per_end_date?: string | null;
  rtc_date?: string | null;
  public_notification_tier?: number | null;
}

function buildSignal(parentSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  return parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
}

function toSourceType(code?: string): string | undefined {
  switch (code?.toUpperCase()) {
    case "SW":
      return "Surface Water";
    case "GW":
      return "Groundwater";
    case "SWP":
      return "Surface Water (Purchased)";
    case "GWP":
      return "Groundwater (Purchased)";
    case "GU":
      return "Groundwater Under Direct Influence of Surface Water";
    default:
      return code || undefined;
  }
}

const fetchViolations = async ({
  pwsid,
  parentSignal,
}: {
  pwsid: string;
  parentSignal?: AbortSignal;
}) => {
  const violUrl = `${EPA_EFSERVICE_BASE}/VIOLATION/PWSID/${encodeURIComponent(pwsid)}/IS_HEALTH_BASED_IND/Y/ROWS/0:50/JSON`;

  const violRes = await fetch(violUrl, {
    signal: buildSignal(parentSignal),
    headers: { Accept: "application/json" },
  });

  return violRes;
};

/**
 * Looks up the primary active Community Water System (CWS) serving the city/state
 * and its recent health-based Safe Drinking Water Act violations via keyless EPA Envirofacts.
 */

const mapViolations = (
  rawViolations: EpaViolationRow[],
): WaterViolationSummary[] => {
  return (Array.isArray(rawViolations) ? rawViolations : []).map((v) => ({
    violationId: v.violation_id ?? "unknown",
    categoryCode: v.violation_category_code ?? "UNKNOWN",
    violationCode: v.violation_code ?? "UNKNOWN",
    contaminantCode: v.contaminant_code ?? "UNKNOWN",
    complianceStatus: v.compliance_status_code ?? "UNKNOWN",
    periodBegin: v.compl_per_begin_date ?? null,
    periodEnd: v.compl_per_end_date ?? null,
    returnedToComplianceAt: v.rtc_date ?? null,
    publicNotificationTier: v.public_notification_tier ?? null,
  }));
};
export async function fetchWaterSystem(
  addr: ResolvedAddress,
  parentSignal?: AbortSignal,
): Promise<WaterSystemSummary> {
  const state = encodeURIComponent(addr.state.trim().toUpperCase());
  const city = encodeURIComponent(addr.city.trim().toUpperCase());

  if (!state || !city) {
    return {
      status: "not_found",
      healthBasedViolationCount: 0,
      openHealthBasedViolationCount: 0,
      recentHealthBasedViolations: [],
      summary: "Missing city/state needed for EPA SDWIS lookup.",
      source: SOURCE_LABEL,
    };
  }

  const waterSystemUrl = `${EPA_EFSERVICE_BASE}/WATER_SYSTEM/STATE_CODE/${state}/CITY_NAME/${city}/PWS_ACTIVITY_CODE/A/PWS_TYPE_CODE/CWS/ROWS/0:15/JSON`;
  const sysRes = await fetch(waterSystemUrl, {
    signal: buildSignal(parentSignal),
    headers: { Accept: "application/json" },
  });

  if (!sysRes.ok) {
    throw new Error(`EPA SDWIS WATER_SYSTEM HTTP ${sysRes.status}`);
  }

  const waterSystems = (await sysRes.json()) as EpaWaterSystemRow[];

  const missingWaterSystems =
    !Array.isArray(waterSystems) || waterSystems.length === 0;

  if (missingWaterSystems) {
    return {
      status: "not_found",
      healthBasedViolationCount: 0,
      openHealthBasedViolationCount: 0,
      recentHealthBasedViolations: [],
      summary: `No active Community Water System found in EPA SDWIS for ${addr.city}, ${addr.state}.`,
      source: SOURCE_LABEL,
    };
  }

  // Pick the largest active Community Water System serving this city
  const largestCommunityWaterSystem = [...waterSystems].sort(
    (a, b) =>
      (b.population_served_count ?? 0) - (a.population_served_count ?? 0),
  )[0];

  if (!largestCommunityWaterSystem.pwsid) {
    return {
      status: "not_found",
      healthBasedViolationCount: 0,
      openHealthBasedViolationCount: 0,
      recentHealthBasedViolations: [],
      summary: `Matched water system for ${addr.city}, ${addr.state} lacked a PWSID.`,
      source: SOURCE_LABEL,
    };
  }

  const rawViolationsRes = await fetchViolations({
    pwsid: largestCommunityWaterSystem.pwsid,
    parentSignal: parentSignal,
  });
  
  const violations = await rawViolationsRes.json();
  
  const mappedViolations = mapViolations(violations);

  const sortedViolations = mappedViolations.sort((a, b) =>
    (b.periodBegin ?? "").localeCompare(a.periodBegin ?? ""),
  );

  const openCount = sortedViolations.filter(
    (v) => v.complianceStatus.toUpperCase() !== "R",
  ).length;

  const populationServedTxt =
    typeof largestCommunityWaterSystem.population_served_count === "number"
      ? `${largestCommunityWaterSystem.population_served_count.toLocaleString()} residents`
      : "local residents";

  return {
    status: "ok",
    pwsid: largestCommunityWaterSystem.pwsid,
    name:
      largestCommunityWaterSystem.pws_name ?? largestCommunityWaterSystem.pwsid,
    sourceType: toSourceType(
      largestCommunityWaterSystem.gw_sw_code ??
        largestCommunityWaterSystem.primary_source_code,
    ),
    populationServed: largestCommunityWaterSystem.population_served_count,
    serviceConnections: largestCommunityWaterSystem.service_connections_count,
    healthBasedViolationCount: mappedViolations.length,
    openHealthBasedViolationCount: openCount,
    recentHealthBasedViolations: sortedViolations.slice(0, 10),
    summary: `${largestCommunityWaterSystem.pws_name ?? largestCommunityWaterSystem.pwsid} (${largestCommunityWaterSystem.pwsid}, serving ${populationServedTxt}): ${violations.length} health-based SDWIS violation(s) on record (${openCount} open / not yet marked returned-to-compliance).`,
    source: SOURCE_LABEL,
  };
}
