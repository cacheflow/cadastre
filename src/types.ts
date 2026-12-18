export type PortalPlatform = "socrata" | "arcgis" | "ckan" | "local_db";

export type DatasetKind =
  "parcels" | "311" | "violations" | "permits" | "health_inspections";

export type MatchType =
  | "exact_bin_bbl"
  | "spatial_contains"
  | "normalized_address"
  | "radius_30m"
  | "stub";

export interface ResolvedAddress {
  input: string;
  normalized: string;
  city: string;
  state: string;
  zip?: string;
  county?: string;
  countyFips?: string;
  censusTract?: string;
  lat: number;
  lng: number;
  provider: "us_census" | "local_parcel" | "nominatim";
  /** NYC-specific building/parcel keys when resolved via NYC GeoSearch */
  bin?: string;
  bbl?: string;
}

export interface SourceProvenance {
  platform: PortalPlatform | "federal";
  // portalHost: string;
  datasetId: string;
  matchType: MatchType;
  fetchedAt: string;
  asOfDate?: string | null;
  sourceUrl?: string;
}

export interface SectionResult<T> {
  status: "ok" | "unsupported" | "error";
  summary: string;
  totalCount: number;
  records: T[];
  provenance?: SourceProvenance;
  error?: string;
}

export interface ViolationRecord {
  id: string;
  openedAt: string;
  status: "open" | "closed" | "unknown";
  severity?: string;
  category: string;
  description: string;
}

export interface ServiceRequest311Record {
  id: string;
  createdAt: string;
  category: string;
  descriptor?: string;
  status: string;
}

export interface PermitRecord {
  id: string;
  filedAt: string;
  workType: string;
  status: string;
  estimatedCostUsd?: number;
  description?: string;
}

export interface HealthInspectionRecord {
  id: string;
  inspectedAt: string;
  businessName: string;
  gradeOrScore?: string;
  criticalViolations: number | null;
  summary?: string;
}

export type FloodRiskLevel =
  "high" | "moderate" | "minimal" | "undetermined" | "unmapped" | "error";

export interface FloodRiskSummary {
  zone: string;
  zoneSubtype?: string;
  highRiskSfha: boolean;
  riskLevel: FloodRiskLevel;
  summary: string;
  baseFloodElevationFt?: number;
  verticalDatum?: string;
  dfirmId?: string;
  source: string;
}

export interface ParcelRecord {
  id: string;
  parcelId: string;
  rawAddress?: string | null;
  normalizedAddress?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  ownerName?: string | null;
  landUse?: string | null;
  taxYear?: string | null;
  gisAcres?: number | null;
  landValueUsd?: number | null;
  improvementValueUsd?: number | null;
  totalValueUsd?: number | null;
}

export interface WaterViolationSummary {
  violationId: string;
  categoryCode: string;
  violationCode: string;
  contaminantCode: string;
  complianceStatus: string;
  periodBegin?: string | null;
  periodEnd?: string | null;
  returnedToComplianceAt?: string | null;
  publicNotificationTier?: number | null;
}

export interface WaterSystemSummary {
  status: "ok" | "not_found" | "error";
  pwsid?: string;
  name?: string;
  sourceType?: string;
  populationServed?: number;
  serviceConnections?: number;
  healthBasedViolationCount: number;
  openHealthBasedViolationCount: number;
  recentHealthBasedViolations: WaterViolationSummary[];
  summary: string;
  source: string;
}

export interface BuildingReport {
  address: ResolvedAddress;
  coverage: "full" | "partial" | "federal_only";
  floodRisk: FloodRiskSummary;
  waterSystem?: WaterSystemSummary;
  parcel?: SectionResult<ParcelRecord>;
  violations: SectionResult<ViolationRecord>;
  serviceRequests311: SectionResult<ServiceRequest311Record>;
  permits: SectionResult<PermitRecord>;
  healthInspections: SectionResult<HealthInspectionRecord>;
}

export type BuildingDossier = BuildingReport;

export interface CityDatasetConfig {
  platform: PortalPlatform;
  portalHost: string;
  datasetId: string;
  /** Whether this dataset covers the whole state, county (via countyFips), or only the named city. Defaults to "city". */
  scope?: "city" | "county" | "state";
  notes?: string;
}

export interface CityConfig {
  id: string;
  name: string;
  state: string;
  /** 5-digit Census county FIPS codes covered by county-scoped datasets (e.g. ["28049"] for Hinds County, MS) */
  countyFips?: string[];
  /** Fallback entry covering state-scoped datasets for any address in `state` when no city/county matches */
  statewide?: boolean;
  /** Jurisdiction keys stored in Supabase Postgres for local_db lookups */
  dbJurisdictions?: string[];
  datasets: Partial<Record<DatasetKind, CityDatasetConfig>>;
}
