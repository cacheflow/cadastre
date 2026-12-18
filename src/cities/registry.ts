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
    dbJurisdictions: ["hinds_ms", "jackson_ms", "ms"],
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
        scope: "county",
        notes: "MSDH food facility inspections in Supabase",
      },
    },
  },
  {
    id: "madison_ms",
    name: "Madison",
    state: "MS",
    countyFips: ["28089"],
    dbJurisdictions: ["madison_ms", "ms"],
    datasets: {
      parcels: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "maris-madison-parcels",
        scope: "county",
        notes:
          "MARIS Madison County Parcels in Supabase PostGIS (Madison, Ridgeland, Canton, Flora)",
      },
      health_inspections: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "health_inspections",
        scope: "county",
        notes: "MSDH food facility inspections in Supabase",
      },
    },
  },
  {
    id: "rankin_ms",
    name: "Brandon",
    state: "MS",
    countyFips: ["28121"],
    dbJurisdictions: ["rankin_ms", "ms"],
    datasets: {
      parcels: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "maris-rankin-parcels",
        scope: "county",
        notes:
          "MARIS Rankin County Parcels in Supabase PostGIS (Flowood, Brandon, Pearl, Richland)",
      },
      health_inspections: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "health_inspections",
        scope: "county",
        notes: "MSDH food facility inspections in Supabase",
      },
    },
  },
  {
    id: "mississippi",
    name: "Mississippi (Statewide)",
    state: "MS",
    statewide: true,
    dbJurisdictions: ["ms"],
    datasets: {
      health_inspections: {
        platform: "local_db",
        portalHost: "supabase",
        datasetId: "health_inspections",
        scope: "state",
        notes: "MSDH statewide food facility inspections in Supabase",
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
    (c) =>
      !c.statewide &&
      c.name.toLowerCase() === normCity &&
      c.state === normState,
  );
  if (exact) {
    return exact;
  }

  const normFips = countyFips?.trim();
  if (normFips) {
    const byCounty = CITY_REGISTRY.find(
      (c) => c.state === normState && c.countyFips?.includes(normFips),
    );
    if (byCounty) {
      return byCounty;
    }
  }

  return CITY_REGISTRY.find((c) => c.statewide && c.state === normState);
}

function resolveDatasetConfig(
  addr: ResolvedAddress,
  city: CityConfig | undefined,
  kind: DatasetKind,
) {
  const cfg = city?.datasets[kind];
  if (!cfg || !city) {
    return undefined;
  }

  if (cfg.scope === "state") {
    return addr.state.trim().toUpperCase() === city.state ? cfg : undefined;
  }

  const isExactCity =
    !city.statewide &&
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
  if (!cfg || !city) {
    return unsupportedSection("parcels", `${addr.city}, ${addr.state}`);
  }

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
  if (!cfg || !city) {
    return unsupportedSection("violations", `${addr.city}, ${addr.state}`);
  }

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
  if (!cfg || !city) {
    return unsupportedSection("311", `${addr.city}, ${addr.state}`);
  }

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
  if (!cfg || !city) {
    return unsupportedSection("permits", `${addr.city}, ${addr.state}`);
  }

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
    return unsupportedSection(
      "health_inspections",
      `${addr.city}, ${addr.state}`,
    );
  }

  if (cfg.platform === "local_db") {
    return queryHealthInspectionsFromDb(
      addr,
      city.dbJurisdictions ?? [city.id],
    );
  }

  return unsupportedSection(
    "health_inspections",
    `${addr.city}, ${addr.state}`,
  );
}
