-- Applied transactionally by scripts/migrate.ts. Do not edit after deployment.
create table data_sources (
  id bigint generated always as identity primary key,
  source_key text not null unique check (length(trim(source_key)) > 0),
  name text not null,
  jurisdiction text not null,
  dataset_kind text not null,
  source_url text,
  created_at timestamptz not null default now()
);

alter table ingestion_runs
  add column source_id bigint references data_sources(id),
  add column status text not null default 'legacy_unknown',
  add column started_at timestamptz,
  add column completed_at timestamptz,
  add column error_message text,
  add column import_mode text not null default 'upsert',
  add constraint ingestion_status check (status in ('legacy_unknown', 'running', 'succeeded', 'failed')),
  add constraint ingestion_mode check (import_mode in ('upsert', 'snapshot')),
  add constraint ingestion_count check (row_count >= 0) not valid,
  add constraint ingestion_completion check (
    status not in ('succeeded', 'failed') or completed_at is not null
  ),
  add constraint ingestion_run_source_unique unique (id, source_id);
alter table ingestion_runs alter column status set default 'running';
alter table ingestion_runs alter column started_at set default now();
-- NOT VALID preserves existing unattributed rows, while enforcing new writes.
alter table ingestion_runs add constraint ingestion_source_required
  check (source_id is not null) not valid;
create index ingestion_runs_source_latest on ingestion_runs (source_id, completed_at desc)
  where status = 'succeeded';

-- Keep legacy records unattributed. Never infer their source from the latest run.
do $$
declare
  tbl text;
  external_key text;
begin
  foreach tbl in array array['parcels', 'permits', 'code_violations', 'service_requests_311', 'health_inspections'] loop
    external_key := case when tbl = 'parcels' then 'parcel_id' else 'external_id' end;
    execute format('alter table %I
      add column source_id bigint references data_sources(id),
      add column ingestion_run_id bigint,
      add column first_seen_at timestamptz,
      add column last_seen_at timestamptz,
      add column source_updated_at timestamptz,
      add column is_active boolean not null default true,
      add constraint %I foreign key (ingestion_run_id, source_id)
        references ingestion_runs(id, source_id),
      add constraint %I check (source_id is not null) not valid,
      add constraint %I check (ingestion_run_id is not null) not valid',
      tbl, tbl || '_run_source_fk', tbl || '_source_required', tbl || '_run_required');
    execute format('alter table %I alter column first_seen_at set default now(),
      alter column last_seen_at set default now()', tbl);
    execute format('alter table %I drop constraint %I', tbl, tbl || '_jurisdiction_' || external_key || '_key');
    execute format('create unique index %I on %I (source_id, %I)', tbl || '_source_external_unique', tbl, external_key);
    execute format('create unique index %I on %I (jurisdiction, %I) where source_id is null', tbl || '_legacy_external_unique', tbl, external_key);
    execute format('create index %I on %I (ingestion_run_id, source_id)', tbl || '_run_idx', tbl);
  end loop;
end $$;

-- Preserve reported parcel IDs; matched_parcel_id is an independently verified link.
alter table permits add column matched_parcel_id bigint references parcels(id), add column parcel_match_method text;
alter table code_violations add column matched_parcel_id bigint references parcels(id), add column parcel_match_method text;
create index permits_matched_parcel_idx on permits(matched_parcel_id);
create index violations_matched_parcel_idx on code_violations(matched_parcel_id);

alter table health_inspections
  alter column critical_violations drop not null,
  alter column critical_violations drop default,
  add constraint health_critical_nonnegative check (critical_violations >= 0) not valid;
-- Existing zeroes cannot be distinguished from the old default: leave them intact
-- and flag the need for source verification rather than rewriting historical facts.
comment on column health_inspections.critical_violations is
  'NULL means unknown. Legacy zeroes may be old defaults; verify against source before treating them as confirmed.';
