import {
  query311FromDb,
  queryHealthInspectionsFromDb,
  queryParcelFromDb,
  queryPermitsFromDb,
  queryViolationsFromDb,
} from "../db/queries.js";
import type {
  CityConfig,
  DatasetKind,
  HealthInspectionRecord,
  ParcelRecord,
  PermitRecord,
  ResolvedAddress,
  SectionResult,
  ServiceRequest311Record,
  ViolationRecord,
} from "../types.js";

/**
 * Declarative registry mapping (city, state) -> portal platform + dataset IDs.
 * Add new cities here without changing tool or transport code.
 */
export const CITY_REGISTRY: CityConfig[] = [
  {
    id: "jackson",
    name: "Jackson",
    state: "MS",
    countyFips: ["28049"],
    dbJurisdictions: ["hinds_ms", "jackson_ms"],
    datasets: {
      parcels: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "maris-hinds-parcels",
        scope: "county",
        notes: "MARIS Hinds County Parcels in Supabase PostGIS",
      },
      violations: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "code_violations",
        notes: "City of Jackson Code Services exports in Supabase",
      },
      "311": {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "service_requests_311",
        notes: "City of Jackson 311 Action Line exports in Supabase",
      },
      permits: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "permits",
        notes: "City of Jackson OpenGov / FOIA permit records in Supabase",
      },
      health_inspections: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "health_inspections",
        notes: "MSDH Jackson food facility inspections in Supabase",
      },
    },
  },
];

export function findCity(
  city: string,
  state: string,
  countyFips?: string,
): CityConfig | undefined {
  const normCity = city.trim().toLowerCase();
  const normState = state.trim().toUpperCase();
  const exact = CITY_REGISTRY.find(
    (c) => c.name.toLowerCase() === normCity && c.state === normState,
  );
  if (exact) return exact;

  const normFips = countyFips?.trim();
  if (normFips) {
    return CITY_REGISTRY.find(
      (c) => c.state === normState && c.countyFips?.includes(normFips),
    );
  }
  return undefined;
}

function resolveDatasetConfig(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
  kind: DatasetKind,
) {
  const cfg = city?.datasets[kind];
  if (!cfg || !city) return undefined;

  const isExactCity =
    addr.city.trim().toLowerCase() === city.name.toLowerCase() &&
    addr.state.trim().toUpperCase() === city.state;

  // Only allow county-matched fallback for datasets explicitly scoped to the county,
  // so e.g. a Raymond, MS address hits Hinds County parcels without falsely reporting
  // "0 City of Jackson permits found".
  if (!isExactCity && cfg.scope !== "county") {
    return undefined;
  }

  return cfg;
}

export { geocodeAddress } from "../geocoder.js";

export { fetchFloodRisk } from "../federal/fema.js";
export { fetchWaterSystem } from "../federal/epa.js";

function unsupportedSection<T>(
  kind: DatasetKind,
  cityLabel: string,
): SectionResult<T> {
  return {
    status: "unsupported",
    summary: `No ${kind} adapter configured for ${cityLabel}.`,
    totalCount: 0,
    records: [],
  };
}

export async function fetchParcel(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
): Promise<SectionResult<ParcelRecord>> {
  const cfg = resolveDatasetConfig(addr, city, "parcels");
  if (!cfg || !city) return unsupportedSection("parcels", `${addr.city}, ${addr.state}`);

  if (cfg.platform === "local_db") {
    return queryParcelFromDb(addr, city.dbJurisdictions ?? [city.id]);
  }

  return unsupportedSection("parcels", `${addr.city}, ${addr.state}`);
}

/**
 * Dispatches to local_db (Supabase PostGIS) or future Socrata / ArcGIS / CKAN drivers.
 */
export async function fetchViolations(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
  statusFilter: "open" | "all",
): Promise<SectionResult<ViolationRecord>> {
  const cfg = resolveDatasetConfig(addr, city, "violations");
  if (!cfg || !city) return unsupportedSection("violations", `${addr.city}, ${addr.state}`);

  if (cfg.platform === "local_db") {
    return queryViolationsFromDb(
      addr,
      city.dbJurisdictions ?? [city.id],
      statusFilter,
    );
  }

  return unsupportedSection("violations", `${addr.city}, ${addr.state}`);
}

export async function fetch311(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
  lookbackMonths: number,
): Promise<SectionResult<ServiceRequest311Record>> {
  const cfg = resolveDatasetConfig(addr, city, "311");
  if (!cfg || !city) return unsupportedSection("311", `${addr.city}, ${addr.state}`);

  if (cfg.platform === "local_db") {
    return query311FromDb(
      addr,
      city.dbJurisdictions ?? [city.id],
      lookbackMonths,
    );
  }

  return unsupportedSection("311", `${addr.city}, ${addr.state}`);
}

export async function fetchPermits(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
): Promise<SectionResult<PermitRecord>> {
  const cfg = resolveDatasetConfig(addr, city, "permits");
  if (!cfg || !city) return unsupportedSection("permits", `${addr.city}, ${addr.state}`);

  if (cfg.platform === "local_db") {
    return queryPermitsFromDb(addr, city.dbJurisdictions ?? [city.id]);
  }

  return unsupportedSection("permits", `${addr.city}, ${addr.state}`);
}

export async function fetchHealthInspections(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
): Promise<SectionResult<HealthInspectionRecord>> {
  const cfg = resolveDatasetConfig(addr, city, "health_inspections");
  if (!cfg || !city) {
    return unsupportedSection("health_inspections", `${addr.city}, ${addr.state}`);
  }

  if (cfg.platform === "local_db") {
    return queryHealthInspectionsFromDb(
      addr,
      city.dbJurisdictions ?? [city.id],
    );
  }

  return unsupportedSection("health_inspections", `${addr.city}, ${addr.state}`);
}
