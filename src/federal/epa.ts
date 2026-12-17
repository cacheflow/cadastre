import type {
  ResolvedAddress,
  WaterSystemSummary,
  WaterViolationSummary,
} from "../types.js";

const EPA_EFSERVICE_BASE = "https://data.epa.gov/efservice";
const DEFAULT_TIMEOUT_MS = 8_000;
const SOURCE_LABEL = "EPA Envirofacts SDWIS (Safe Drinking Water Information System)";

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

/**
 * Looks up the primary active Community Water System (CWS) serving the city/state
 * and its recent health-based Safe Drinking Water Act violations via keyless EPA Envirofacts.
 */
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

  const systemsUrl = `${EPA_EFSERVICE_BASE}/WATER_SYSTEM/STATE_CODE/${state}/CITY_NAME/${city}/PWS_ACTIVITY_CODE/A/PWS_TYPE_CODE/CWS/ROWS/0:15/JSON`;
  const sysRes = await fetch(systemsUrl, {
    signal: buildSignal(parentSignal),
    headers: { Accept: "application/json" },
  });

  if (!sysRes.ok) {
    throw new Error(`EPA SDWIS WATER_SYSTEM HTTP ${sysRes.status}`);
  }

  const systems = (await sysRes.json()) as EpaWaterSystemRow[];

  if (!Array.isArray(systems) || systems.length === 0) {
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
  const primary = [...systems].sort(
    (a, b) => (b.population_served_count ?? 0) - (a.population_served_count ?? 0),
  )[0];

  if (!primary.pwsid) {
    return {
      status: "not_found",
      healthBasedViolationCount: 0,
      openHealthBasedViolationCount: 0,
      recentHealthBasedViolations: [],
      summary: `Matched water system for ${addr.city}, ${addr.state} lacked a PWSID.`,
      source: SOURCE_LABEL,
    };
  }

  const violUrl = `${EPA_EFSERVICE_BASE}/VIOLATION/PWSID/${encodeURIComponent(primary.pwsid)}/IS_HEALTH_BASED_IND/Y/ROWS/0:50/JSON`;
  const violRes = await fetch(violUrl, {
    signal: buildSignal(parentSignal),
    headers: { Accept: "application/json" },
  });

  if (!violRes.ok) {
    throw new Error(`EPA SDWIS VIOLATION HTTP ${violRes.status}`);
  }

  const rawViolations = (await violRes.json()) as EpaViolationRow[];
  const violations: WaterViolationSummary[] = (
    Array.isArray(rawViolations) ? rawViolations : []
  )
    .map((v) => ({
      violationId: v.violation_id ?? "unknown",
      categoryCode: v.violation_category_code ?? "UNKNOWN",
      violationCode: v.violation_code ?? "UNKNOWN",
      contaminantCode: v.contaminant_code ?? "UNKNOWN",
      complianceStatus: v.compliance_status_code ?? "UNKNOWN",
      periodBegin: v.compl_per_begin_date ?? null,
      periodEnd: v.compl_per_end_date ?? null,
      returnedToComplianceAt: v.rtc_date ?? null,
      publicNotificationTier: v.public_notification_tier ?? null,
    }))
    .sort((a, b) => (b.periodBegin ?? "").localeCompare(a.periodBegin ?? ""));

  const openCount = violations.filter(
    (v) => v.complianceStatus.toUpperCase() !== "R",
  ).length;

  const popStr =
    typeof primary.population_served_count === "number"
      ? `${primary.population_served_count.toLocaleString()} residents`
      : "local residents";

  return {
    status: "ok",
    pwsid: primary.pwsid,
    name: primary.pws_name ?? primary.pwsid,
    sourceType: toSourceType(primary.gw_sw_code ?? primary.primary_source_code),
    populationServed: primary.population_served_count,
    serviceConnections: primary.service_connections_count,
    healthBasedViolationCount: violations.length,
    openHealthBasedViolationCount: openCount,
    recentHealthBasedViolations: violations.slice(0, 10),
    summary: `${primary.pws_name ?? primary.pwsid} (${primary.pwsid}, serving ${popStr}): ${violations.length} health-based SDWIS violation(s) on record (${openCount} open / not yet marked returned-to-compliance).`,
    source: SOURCE_LABEL,
  };
}
