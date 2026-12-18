import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import type {
  DatasetKind,
  HealthInspectionRecord,
  MatchType,
  ParcelRecord,
  PermitRecord,
  ResolvedAddress,
  SectionResult,
  ServiceRequest311Record,
  ViolationRecord,
} from "../types.js";
import { normalizeStreetAddress } from "../utils/normalizeAddress.js";
import { createDatabase } from "./client.js";
import {
  codeViolations,
  healthInspections,
  ingestionRuns,
  parcels,
  permits,
  serviceRequests311,
} from "./schema.js";

const RECORD_LIMIT = 25;
const NEARBY_PARCEL_METERS = 45;
const ADDRESS_PARCEL_SANITY_METERS = 1_000;
const NEARBY_RECORD_METERS = 35;

let sharedConnection: ReturnType<typeof createDatabase> | null = null;

/**
 * Returns the process-wide Drizzle/pg connection if DATABASE_URL is configured,
 * or null when running in API-only mode without a database.
 */
export function getOptionalDatabase() {
  if (!process.env.DATABASE_URL?.trim()) {
    return null;
  }
  if (!sharedConnection) {
    sharedConnection = createDatabase();
  }
  return sharedConnection;
}

export async function closeDatabase(): Promise<void> {
  if (!sharedConnection) {
    return;
  }
  const conn = sharedConnection;
  sharedConnection = null;
  await conn.close();
}

function dbUnavailable<T>(kind: DatasetKind): SectionResult<T> {
  return {
    status: "unsupported",
    summary: `DATABASE_URL is not configured; cannot query local ${kind} records.`,
    totalCount: 0,
    records: [],
  };
}

function extractStreetLine(normalized: string): string {
  return (
    normalizeStreetAddress(normalized) ??
    normalized.split(",")[0]?.trim().toUpperCase() ??
    normalized.toUpperCase()
  );
}

function asFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string" && val.trim() !== "") {
    const num = Number(val);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

async function latestRunMeta(
  jurisdictions: string[],
  datasetKind: DatasetKind,
): Promise<{
  hasData: boolean;
  asOfDate: string | null;
  sourceName: string | null;
}> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return { hasData: false, asOfDate: null, sourceName: null };
  }

  const [run] = await conn.db
    .select({
      asOfDate: ingestionRuns.asOfDate,
      sourceName: ingestionRuns.sourceName,
    })
    .from(ingestionRuns)
    .where(
      and(
        inArray(ingestionRuns.jurisdiction, jurisdictions),
        eq(ingestionRuns.datasetKind, datasetKind),
        eq(ingestionRuns.status, "succeeded"),
      ),
    )
    .orderBy(desc(ingestionRuns.completedAt))
    .limit(1);

  return {
    hasData: Boolean(run),
    asOfDate: run?.asOfDate ?? null,
    sourceName: run?.sourceName ?? null,
  };
}

function notIngestedYet<T>(
  kind: DatasetKind,
  jurisdictions: string[],
): SectionResult<T> {
  return {
    status: "unsupported",
    summary: `No ${kind} data has been ingested into Supabase for ${jurisdictions.join("/")} yet.`,
    totalCount: 0,
    records: [],
  };
}

function mapParcelRow(row: typeof parcels.$inferSelect): ParcelRecord {
  const raw = row.rawPayload ?? {};
  const imp1 = asFiniteNumber(raw.IMPVAL1) ?? 0;
  const imp2 = asFiniteNumber(raw.IMPVAL2) ?? 0;
  const hasImp = raw.IMPVAL1 !== undefined || raw.IMPVAL2 !== undefined;

  return {
    id: row.id.toString(),
    parcelId: row.parcelId,
    rawAddress: row.rawAddress,
    normalizedAddress: row.normalizedAddress,
    city: row.city,
    state: row.state,
    zip: row.zip,
    ownerName: row.ownerName,
    landUse: row.landUse,
    taxYear: typeof raw.TAXYEAR === "string" ? raw.TAXYEAR : null,
    gisAcres: asFiniteNumber(raw.GISACRES),
    landValueUsd: asFiniteNumber(raw.LANDVAL),
    improvementValueUsd: hasImp ? imp1 + imp2 : null,
    totalValueUsd: asFiniteNumber(raw.TOTVAL),
  };
}

/**
 * Looks up the parcel covering an address Postgres/PostGIS.
 * 1. Exact numbered normalized_address match near the geocoded point (avoids
 *    hitting road right-of-way polygons from TIGER street-centerline points).
 * 2. Fallback: PostGIS ST_Contains excluding road ROW / unowned mega-polygons.
 * 3. Fallback: nearest non-ROW parcel polygon within 45m.
 */
export async function queryParcelFromDb(
  addr: ResolvedAddress,
  jurisdictions: string[],
): Promise<SectionResult<ParcelRecord>> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return dbUnavailable("parcels");
  }

  const point4326 = sql`ST_SetSRID(ST_Point(${addr.lng}, ${addr.lat}), 4326)`;
  const streetLine = extractStreetLine(addr.normalized);
  const hasHouseNumber = /^\d+\s+/.test(streetLine);
  // MARIS stores connected city street right-of-way networks as huge unaddressed,
  // unowned $0 polygons (e.g. parcel_id "000000000000000010", 6,181 acres).
  const notRoadRow = sql`(${parcels.rawAddress} IS NOT NULL OR ${parcels.ownerName} IS NOT NULL)`;

  let matchType: MatchType = "normalized_address";
  let rows: Array<typeof parcels.$inferSelect> = [];

  if (hasHouseNumber) {
    rows = await conn.db
      .select()
      .from(parcels)
      .where(
        and(
          inArray(parcels.jurisdiction, jurisdictions),
          eq(parcels.isActive, true),
          or(
            eq(parcels.normalizedAddress, streetLine),
            eq(parcels.normalizedAddress, addr.normalized.toUpperCase()),
          ),
          sql`(${parcels.centroid} IS NULL OR ST_DWithin(${parcels.centroid}, ${point4326}::geography, ${ADDRESS_PARCEL_SANITY_METERS}))`,
        ),
      )
      .orderBy(
        sql`ST_Distance(${parcels.centroid}, ${point4326}::geography) ASC NULLS LAST`,
      )
      .limit(5);
  }

  if (rows.length === 0) {
    matchType = "spatial_contains";
    rows = await conn.db
      .select()
      .from(parcels)
      .where(
        and(
          inArray(parcels.jurisdiction, jurisdictions),
          eq(parcels.isActive, true),
          notRoadRow,
          sql`${parcels.geom} IS NOT NULL AND ST_Contains(${parcels.geom}, ${point4326})`,
        ),
      )
      .orderBy(sql`ST_Area(${parcels.geom}) ASC`)
      .limit(5);
  }

  if (rows.length === 0) {
    matchType = "radius_30m";
    rows = await conn.db
      .select()
      .from(parcels)
      .where(
        and(
          inArray(parcels.jurisdiction, jurisdictions),
          eq(parcels.isActive, true),
          notRoadRow,
          sql`${parcels.geom} IS NOT NULL AND ST_DWithin(${parcels.geom}::geography, ${point4326}::geography, ${NEARBY_PARCEL_METERS})`,
        ),
      )
      .orderBy(
        sql`ST_Distance(${parcels.geom}::geography, ${point4326}::geography)`,
      )
      .limit(3);
  }

  const meta = await latestRunMeta(jurisdictions, "parcels");
  const mapped = rows.map(mapParcelRow);
  if (!meta.hasData && mapped.length === 0) {
    return notIngestedYet("parcels", jurisdictions);
  }

  return {
    status: "ok",
    summary:
      mapped.length > 0
        ? `Matched ${mapped.length} parcel(s) in Postgres (${matchType}).`
        : `No active parcel matched ${addr.normalized} in ${jurisdictions.join("/")}.`,
    totalCount: mapped.length,
    records: mapped,
    provenance: {
      platform: "local_db",
      datasetId: meta.sourceName ?? jurisdictions.join(","),
      matchType,
      asOfDate: meta.asOfDate,
      fetchedAt: new Date().toISOString(),
    },
  };
}

export interface LocalParcelGeocode {
  normalizedAddress: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number;
  lng: number;
}

/**
 * Fallback geocoder lookup against already-loaded active parcels in Postgres.
 * Only returns a match when the numbered street address uniquely resolves in the
 * requested state/city/zip so ambiguous streets never snap to the wrong lot.
 */
export async function findParcelGeocodeInDb(params: {
  streetLine: string;
  city?: string;
  state?: string;
  zip?: string;
}): Promise<LocalParcelGeocode | null> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return null;
  }
  if (!/^\d+\s+/.test(params.streetLine)) {
    return null;
  }
  if (!params.state && !params.zip && !params.city) {
    return null;
  }

  const conditions = [
    eq(parcels.isActive, true),
    eq(parcels.normalizedAddress, params.streetLine),
    sql`${parcels.centroid} IS NOT NULL`,
  ];

  if (params.state) {
    conditions.push(eq(parcels.state, params.state.toUpperCase()));
  }
  if (params.zip) {
    conditions.push(
      sql`left(btrim(${parcels.zip}), 5) = ${params.zip.slice(0, 5)}`,
    );
  } else if (params.city) {
    conditions.push(
      sql`upper(btrim(${parcels.city})) = ${params.city.toUpperCase()}`,
    );
  }

  const rows = await conn.db
    .select({
      normalizedAddress: parcels.normalizedAddress,
      city: parcels.city,
      state: parcels.state,
      zip: parcels.zip,
      lat: sql<number>`ST_Y(${parcels.centroid}::geometry)`,
      lng: sql<number>`ST_X(${parcels.centroid}::geometry)`,
    })
    .from(parcels)
    .where(and(...conditions))
    .limit(2);

  if (rows.length !== 1) {
    return null;
  }
  const row = rows[0];
  if (
    !row.normalizedAddress ||
    !Number.isFinite(row.lat) ||
    !Number.isFinite(row.lng)
  ) {
    return null;
  }

  return {
    normalizedAddress: row.normalizedAddress,
    city: row.city,
    state: row.state,
    zip: row.zip,
    lat: Number(row.lat),
    lng: Number(row.lng),
  };
}

export async function queryViolationsFromDb(
  addr: ResolvedAddress,
  jurisdictions: string[],
  statusFilter: "open" | "all",
): Promise<SectionResult<ViolationRecord>> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return dbUnavailable("violations");
  }

  const point4326 = sql`ST_SetSRID(ST_Point(${addr.lng}, ${addr.lat}), 4326)::geography`;
  const streetLine = extractStreetLine(addr.normalized);

  const conditions = [
    inArray(codeViolations.jurisdiction, jurisdictions),
    eq(codeViolations.isActive, true),
    or(
      eq(codeViolations.normalizedAddress, streetLine),
      eq(codeViolations.normalizedAddress, addr.normalized.toUpperCase()),
      sql`${codeViolations.location} IS NOT NULL AND ST_DWithin(${codeViolations.location}, ${point4326}, ${NEARBY_RECORD_METERS})`,
    ),
  ];

  if (statusFilter === "open") {
    conditions.push(eq(codeViolations.status, "open"));
  }

  const rows = await conn.db
    .select()
    .from(codeViolations)
    .where(and(...conditions))
    .orderBy(desc(codeViolations.openedAt))
    .limit(RECORD_LIMIT);

  const meta = await latestRunMeta(jurisdictions, "violations");
  if (!meta.hasData && rows.length === 0) {
    return notIngestedYet("violations", jurisdictions);
  }

  return {
    status: "ok",
    summary:
      rows.length > 0
        ? `Found ${rows.length} ${statusFilter === "open" ? "open " : ""}code violation(s).`
        : `No ${statusFilter === "open" ? "open " : ""}code violations loaded for ${addr.normalized}.`,
    totalCount: rows.length,
    records: rows.map((r) => ({
      id: r.externalId,
      openedAt: r.openedAt ?? "",
      status:
        r.status === "open" || r.status === "closed" ? r.status : "unknown",
      severity: r.severity ?? undefined,
      category: r.category,
      description: r.description,
    })),
    provenance: {
      platform: "local_db",
      datasetId: meta.sourceName ?? "code_violations",
      matchType: "normalized_address",
      asOfDate: meta.asOfDate,
      fetchedAt: new Date().toISOString(),
    },
  };
}

export async function query311FromDb(
  addr: ResolvedAddress,
  jurisdictions: string[],
  lookbackMonths: number,
): Promise<SectionResult<ServiceRequest311Record>> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return dbUnavailable("311");
  }

  const point4326 = sql`ST_SetSRID(ST_Point(${addr.lng}, ${addr.lat}), 4326)::geography`;
  const streetLine = extractStreetLine(addr.normalized);
  const since = new Date();
  since.setMonth(since.getMonth() - lookbackMonths);

  const rows = await conn.db
    .select()
    .from(serviceRequests311)
    .where(
      and(
        inArray(serviceRequests311.jurisdiction, jurisdictions),
        eq(serviceRequests311.isActive, true),
        gte(serviceRequests311.createdAt, since.toISOString()),
        or(
          eq(serviceRequests311.normalizedAddress, streetLine),
          eq(
            serviceRequests311.normalizedAddress,
            addr.normalized.toUpperCase(),
          ),
          sql`${serviceRequests311.location} IS NOT NULL AND ST_DWithin(${serviceRequests311.location}, ${point4326}, ${NEARBY_RECORD_METERS})`,
        ),
      ),
    )
    .orderBy(desc(serviceRequests311.createdAt))
    .limit(RECORD_LIMIT);

  const meta = await latestRunMeta(jurisdictions, "311");
  if (!meta.hasData && rows.length === 0) {
    return notIngestedYet("311", jurisdictions);
  }

  return {
    status: "ok",
    summary:
      rows.length > 0
        ? `Found ${rows.length} 311 request(s) in the last ${lookbackMonths} months.`
        : `No 311 requests loaded for ${addr.normalized} (last ${lookbackMonths}m).`,
    totalCount: rows.length,
    records: rows.map((r) => ({
      id: r.externalId,
      createdAt: r.createdAt ?? "",
      category: r.category,
      descriptor: r.descriptor ?? undefined,
      status: r.status,
    })),
    provenance: {
      platform: "local_db",
      datasetId: meta.sourceName ?? "service_requests_311",
      matchType: "normalized_address",
      asOfDate: meta.asOfDate,
      fetchedAt: new Date().toISOString(),
    },
  };
}

export async function queryPermitsFromDb(
  addr: ResolvedAddress,
  jurisdictions: string[],
): Promise<SectionResult<PermitRecord>> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return dbUnavailable("permits");
  }

  const point4326 = sql`ST_SetSRID(ST_Point(${addr.lng}, ${addr.lat}), 4326)::geography`;
  const streetLine = extractStreetLine(addr.normalized);

  const rows = await conn.db
    .select()
    .from(permits)
    .where(
      and(
        inArray(permits.jurisdiction, jurisdictions),
        eq(permits.isActive, true),
        or(
          eq(permits.normalizedAddress, streetLine),
          eq(permits.normalizedAddress, addr.normalized.toUpperCase()),
          sql`${permits.location} IS NOT NULL AND ST_DWithin(${permits.location}, ${point4326}, ${NEARBY_RECORD_METERS})`,
        ),
      ),
    )
    .orderBy(desc(permits.filedAt))
    .limit(RECORD_LIMIT);

  const meta = await latestRunMeta(jurisdictions, "permits");
  if (!meta.hasData && rows.length === 0) {
    return notIngestedYet("permits", jurisdictions);
  }

  return {
    status: "ok",
    summary:
      rows.length > 0
        ? `Found ${rows.length} building permit(s).`
        : `No building permits loaded for ${addr.normalized}.`,
    totalCount: rows.length,
    records: rows.map((r) => ({
      id: r.externalId,
      filedAt: r.filedAt ?? "",
      workType: r.workType,
      status: r.status,
      estimatedCostUsd:
        r.estimatedCostUsd !== null ? Number(r.estimatedCostUsd) : undefined,
      description: r.description ?? undefined,
    })),
    provenance: {
      platform: "local_db",
      datasetId: meta.sourceName ?? "permits",
      matchType: "normalized_address",
      asOfDate: meta.asOfDate,
      fetchedAt: new Date().toISOString(),
    },
  };
}

export async function queryHealthInspectionsFromDb(
  addr: ResolvedAddress,
  jurisdictions: string[],
): Promise<SectionResult<HealthInspectionRecord>> {
  const conn = getOptionalDatabase();
  if (!conn) {
    return dbUnavailable("health_inspections");
  }

  const point4326 = sql`ST_SetSRID(ST_Point(${addr.lng}, ${addr.lat}), 4326)::geography`;
  const streetLine = extractStreetLine(addr.normalized);
  const normCity = addr.city.trim().toUpperCase();
  const normZip = addr.zip?.trim().slice(0, 5) ?? "";

  // Guard street-only normalized_address matches when statewide jurisdictions
  // (e.g. "ms") are queried so "100 MAIN ST" in Jackson never returns Tupelo rows.
  const localityGuard = normZip
    ? sql`(
        left(btrim(coalesce(${healthInspections.rawPayload}->'facility'->>'facility_zip', '')), 5) = ${normZip}
        OR upper(btrim(coalesce(${healthInspections.rawPayload}->'facility'->>'facility_city', ''))) = ${normCity}
        OR (
          coalesce(${healthInspections.rawPayload}->'facility'->>'facility_zip', '') = ''
          AND coalesce(${healthInspections.rawPayload}->'facility'->>'facility_city', '') = ''
        )
      )`
    : sql`(
        upper(btrim(coalesce(${healthInspections.rawPayload}->'facility'->>'facility_city', ''))) = ${normCity}
        OR coalesce(${healthInspections.rawPayload}->'facility'->>'facility_city', '') = ''
      )`;

  const rows = await conn.db
    .select()
    .from(healthInspections)
    .where(
      and(
        inArray(healthInspections.jurisdiction, jurisdictions),
        eq(healthInspections.isActive, true),
        or(
          and(
            or(
              eq(healthInspections.normalizedAddress, streetLine),
              eq(
                healthInspections.normalizedAddress,
                addr.normalized.toUpperCase(),
              ),
            ),
            localityGuard,
          ),
          sql`${healthInspections.location} IS NOT NULL AND ST_DWithin(${healthInspections.location}, ${point4326}, ${NEARBY_RECORD_METERS})`,
        ),
      ),
    )
    .orderBy(desc(healthInspections.inspectedAt))
    .limit(RECORD_LIMIT);

  const meta = await latestRunMeta(jurisdictions, "health_inspections");
  if (!meta.hasData && rows.length === 0) {
    return notIngestedYet("health_inspections", jurisdictions);
  }

  return {
    status: "ok",
    summary:
      rows.length > 0
        ? `Found ${rows.length} health inspection record(s).`
        : `No health inspections loaded for ${addr.normalized}.`,
    totalCount: rows.length,
    records: rows.map((r) => ({
      id: r.externalId,
      inspectedAt: r.inspectedAt ?? "",
      businessName: r.businessName,
      gradeOrScore: r.gradeOrScore ?? undefined,
      criticalViolations: r.criticalViolations ?? null,
      summary: r.summary ?? undefined,
    })),
    provenance: {
      platform: "local_db",
      datasetId: meta.sourceName ?? "health_inspections",
      matchType: "normalized_address",
      asOfDate: meta.asOfDate,
      fetchedAt: new Date().toISOString(),
    },
  };
}
