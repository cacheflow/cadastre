import {
  bigint,
  bigserial,
  boolean,
  customType,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// Query mappings for db/001 + db/002. SQL migrations remain authoritative for
// indexes, foreign keys, and NOT VALID constraints. Do not use drizzle-kit push.
// These PostGIS values are raw EWKB hex strings, not GeoJSON. Use ST_AsGeoJSON
// in SQL when projecting geometry for API responses.
const geographyPoint = customType<{ data: string; driverData: string }>({
  dataType: () => "geography(Point,4326)",
});
const geometryMultiPolygon = customType<{ data: string; driverData: string }>({
  dataType: () => "geometry(MultiPolygon,4326)",
});
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" });
const reference = (name: string) => bigint(name, { mode: "bigint" });
const recordId = () => bigserial("id", { mode: "bigint" }).primaryKey();
const rawPayload = () =>
  jsonb("raw_payload").$type<Record<string, unknown>>().notNull().default({});
const address = () => ({
  rawAddress: text("raw_address"),
  normalizedAddress: text("normalized_address"),
});
const observation = () => ({
  // Nullable on reads: migration 002 intentionally preserves unattributed legacy rows.
  // New writes must supply sourceId and ingestionRunId (database CHECK constraints).
  sourceId: reference("source_id"),
  ingestionRunId: reference("ingestion_run_id"),
  firstSeenAt: time("first_seen_at").defaultNow(),
  lastSeenAt: time("last_seen_at").defaultNow(),
  sourceUpdatedAt: time("source_updated_at"),
  isActive: boolean("is_active").notNull().default(true),
});
const externalRecord = () => ({
  id: recordId(),
  jurisdiction: text("jurisdiction").notNull(),
  externalId: text("external_id").notNull(),
  ...address(),
  location: geographyPoint("location"),
  sourceUrl: text("source_url"),
  rawPayload: rawPayload(),
  ingestedAt: time("ingested_at").notNull().defaultNow(),
  ...observation(),
});

export const dataSources = pgTable("data_sources", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  sourceKey: text("source_key").notNull(),
  name: text("name").notNull(),
  jurisdiction: text("jurisdiction").notNull(),
  datasetKind: text("dataset_kind").notNull(),
  sourceUrl: text("source_url"),
  createdAt: time("created_at").notNull().defaultNow(),
});

export const ingestionRuns = pgTable("ingestion_runs", {
  id: recordId(),
  jurisdiction: text("jurisdiction").notNull(),
  datasetKind: text("dataset_kind").notNull(),
  sourceName: text("source_name").notNull(),
  sourceUrl: text("source_url"),
  asOfDate: date("as_of_date", { mode: "string" }),
  rowCount: integer("row_count").notNull().default(0),
  ingestedAt: time("ingested_at").notNull().defaultNow(),
  sourceId: reference("source_id"),
  status: text("status", {
    enum: ["legacy_unknown", "running", "succeeded", "failed"],
  })
    .notNull()
    .default("running"),
  startedAt: time("started_at").defaultNow(),
  completedAt: time("completed_at"),
  errorMessage: text("error_message"),
  importMode: text("import_mode", { enum: ["upsert", "snapshot"] })
    .notNull()
    .default("upsert"),
});

export const parcels = pgTable("parcels", {
  id: recordId(),
  jurisdiction: text("jurisdiction").notNull(),
  parcelId: text("parcel_id").notNull(),
  ...address(),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  ownerName: text("owner_name"),
  landUse: text("land_use"),
  centroid: geographyPoint("centroid"),
  geom: geometryMultiPolygon("geom"),
  rawPayload: rawPayload(),
  updatedAt: time("updated_at").notNull().defaultNow(),
  ...observation(),
});

export const permits = pgTable("permits", {
  ...externalRecord(),
  parcelId: text("parcel_id"),
  filedAt: time("filed_at"),
  issuedAt: time("issued_at"),
  workType: text("work_type").notNull().default("Unknown"),
  status: text("status").notNull().default("Unknown"),
  // Decimal strings preserve exact values; don't implicitly convert money to float.
  estimatedCostUsd: numeric("estimated_cost_usd", { precision: 14, scale: 2 }),
  contractor: text("contractor"),
  description: text("description"),
  matchedParcelId: reference("matched_parcel_id"),
  parcelMatchMethod: text("parcel_match_method"),
});

export const codeViolations = pgTable("code_violations", {
  ...externalRecord(),
  parcelId: text("parcel_id"),
  openedAt: time("opened_at"),
  closedAt: time("closed_at"),
  status: text("status").notNull().default("unknown"),
  severity: text("severity"),
  category: text("category").notNull().default("Code Enforcement"),
  description: text("description").notNull().default(""),
  matchedParcelId: reference("matched_parcel_id"),
  parcelMatchMethod: text("parcel_match_method"),
});

export const serviceRequests311 = pgTable("service_requests_311", {
  ...externalRecord(),
  createdAt: time("created_at"),
  closedAt: time("closed_at"),
  category: text("category").notNull().default("General"),
  descriptor: text("descriptor"),
  status: text("status").notNull().default("Unknown"),
});

export const healthInspections = pgTable("health_inspections", {
  ...externalRecord(),
  businessName: text("business_name").notNull(),
  inspectedAt: time("inspected_at"),
  gradeOrScore: text("grade_or_score"),
  criticalViolations: integer("critical_violations"),
  summary: text("summary"),
});

export type Parcel = typeof parcels.$inferSelect;
export type HealthInspection = typeof healthInspections.$inferSelect;
// SQL accepts legacy NULL provenance on reads, but new records require both keys.
export type NewParcel = typeof parcels.$inferInsert & {
  sourceId: bigint;
  ingestionRunId: bigint;
};
