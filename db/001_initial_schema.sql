-- Supabase / PostgreSQL schema for cadastre
-- Run in Supabase SQL Editor (PostGIS & pg_trgm are available on Supabase by default)

create extension if not exists postgis;
create extension if not exists pg_trgm;

-- 1. Sync & data-freshness provenance (lets MCP report exact "as of" dates)
create table if not exists ingestion_runs (
  id bigserial primary key,
  jurisdiction text not null,           -- e.g. 'jackson_ms'
  dataset_kind text not null,           -- 'parcels' | 'permits' | 'violations' | '311' | 'health_inspections'
  source_name text not null,            -- e.g. 'MARIS Hinds County Parcels 2026'
  source_url text,
  as_of_date date,
  row_count integer not null default 0,
  ingested_at timestamptz not null default now()
);

create index if not exists idx_ingestion_runs_latest
  on ingestion_runs (jurisdiction, dataset_kind, ingested_at desc);

-- 2. Parcels (foundation layer — e.g. MARIS Hinds County shapefile/GeoJSON)
create table if not exists parcels (
  id bigserial primary key,
  jurisdiction text not null,
  parcel_id text not null,              -- PPIN / PIN / BBL
  raw_address text,
  normalized_address text,
  city text,
  state text,
  zip text,
  owner_name text,
  land_use text,
  centroid geography(Point, 4326),
  geom geometry(MultiPolygon, 4326),
  raw_payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (jurisdiction, parcel_id)
);

create index if not exists idx_parcels_norm_addr
  on parcels (jurisdiction, normalized_address);
create index if not exists idx_parcels_geom
  on parcels using gist (geom);
create index if not exists idx_parcels_centroid
  on parcels using gist (centroid);

-- 3. Building permits
create table if not exists permits (
  id bigserial primary key,
  jurisdiction text not null,
  external_id text not null,            -- permit number from OpenGov / city CSV
  parcel_id text,
  raw_address text,
  normalized_address text,
  location geography(Point, 4326),
  filed_at timestamptz,
  issued_at timestamptz,
  work_type text not null default 'Unknown',
  status text not null default 'Unknown',
  estimated_cost_usd numeric(14, 2),
  contractor text,
  description text,
  source_url text,
  raw_payload jsonb not null default '{}'::jsonb,
  ingested_at timestamptz not null default now(),
  unique (jurisdiction, external_id)
);

create index if not exists idx_permits_addr
  on permits (jurisdiction, normalized_address);
create index if not exists idx_permits_parcel
  on permits (jurisdiction, parcel_id) where parcel_id is not null;
create index if not exists idx_permits_location
  on permits using gist (location);

-- 4. Code & housing violations
create table if not exists code_violations (
  id bigserial primary key,
  jurisdiction text not null,
  external_id text not null,
  parcel_id text,
  raw_address text,
  normalized_address text,
  location geography(Point, 4326),
  opened_at timestamptz,
  closed_at timestamptz,
  status text not null default 'unknown', -- 'open' | 'closed' | 'unknown'
  severity text,
  category text not null default 'Code Enforcement',
  description text not null default '',
  source_url text,
  raw_payload jsonb not null default '{}'::jsonb,
  ingested_at timestamptz not null default now(),
  unique (jurisdiction, external_id)
);

create index if not exists idx_violations_addr
  on code_violations (jurisdiction, normalized_address);
create index if not exists idx_violations_parcel
  on code_violations (jurisdiction, parcel_id) where parcel_id is not null;
create index if not exists idx_violations_location
  on code_violations using gist (location);

-- 5. 311 service requests
create table if not exists service_requests_311 (
  id bigserial primary key,
  jurisdiction text not null,
  external_id text not null,
  raw_address text,
  normalized_address text,
  location geography(Point, 4326),
  created_at timestamptz,
  closed_at timestamptz,
  category text not null default 'General',
  descriptor text,
  status text not null default 'Unknown',
  source_url text,
  raw_payload jsonb not null default '{}'::jsonb,
  ingested_at timestamptz not null default now(),
  unique (jurisdiction, external_id)
);

create index if not exists idx_311_addr_created
  on service_requests_311 (jurisdiction, normalized_address, created_at desc);
create index if not exists idx_311_location
  on service_requests_311 using gist (location);

-- 6. Health / food facility inspections (e.g. MSDH Hinds County)
create table if not exists health_inspections (
  id bigserial primary key,
  jurisdiction text not null,
  external_id text not null,            -- permit_id + inspection_date hash if no native ID
  business_name text not null,
  raw_address text,
  normalized_address text,
  location geography(Point, 4326),
  inspected_at timestamptz,
  grade_or_score text,                  -- 'A' | 'B' | 'C' or numeric score
  critical_violations integer not null default 0,
  summary text,
  source_url text,
  raw_payload jsonb not null default '{}'::jsonb,
  ingested_at timestamptz not null default now(),
  unique (jurisdiction, external_id)
);

create index if not exists idx_health_addr
  on health_inspections (jurisdiction, normalized_address);
create index if not exists idx_health_location
  on health_inspections using gist (location);
create index if not exists idx_health_addr_trgm
  on health_inspections using gin (normalized_address gin_trgm_ops);
