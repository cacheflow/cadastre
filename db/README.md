# Schema changes and ingestion

`001_initial_schema.sql` is the original baseline. Leave applied files unchanged; add numbered SQL migrations for subsequent changes. The runner records SHA-256 checksums and executes each migration in a transaction while holding a migration lock. Do not also apply these files with a second migration system.

## Setup and upgrades

Set `DATABASE_URL` using your normal secret/environment configuration, then run:

```sh
npm run db:migrate
```

If you already ran `001_initial_schema.sql` manually, first verify that the existing schema matches that file, then explicitly register the baseline and apply later migrations:

```sh
npm run db:migrate -- --baseline-initial
```

The baseline flag is an operator assertion, not automatic schema verification. Test migrations on a disposable database or staging copy before production. Migration 002 changes write requirements: deploy the updated importer alongside it; older importers will fail rather than write unattributed records.

## Stable identities

Every new source record requires `source_id` and `ingestion_run_id`. Source keys identify a dataset across releases, not a particular download or year. A new annual snapshot should normally retain the same key. Source external IDs are unique within that source, independent of jurisdiction. Internal parcel IDs remain unchanged on upsert.

Existing records and runs retain unknown provenance. Migration 002 does not infer attribution or historical first-seen times. The NOT VALID required-field constraints enforce new writes while preserving legacy rows; updating those rows requires verified source/run attribution. After a verified backfill, validate those constraints. The partial legacy indexes prevent duplicate unattributed IDs.

Reimporting does not automatically merge legacy rows with sourced rows. Reconcile verified legacy identities before relying on unfiltered record counts. Existing zero inspection counts may have come from the old default and need source verification. New missing counts remain NULL.

Reported `parcel_id` strings are separate from optional `matched_parcel_id` foreign keys on permits and violations. Populate matched links only after resolving identity, with `parcel_match_method`; jurisdiction labels alone are insufficient. Establishment identity and historical record revisions can be added in future migrations when their ingest workflows are implemented. `raw_payload` stores the latest source representation, not a version history.

## Parcel imports

Inspect the dataset first to choose a field that is stable and unique within the dataset. Do not assume shapefile row numbers, FID, or OBJECTID are stable across releases.

```sh
npm run parcels:upload -- data/parcels.shp --inspect
npm run parcels:upload -- data/parcels.shp \
  --source-key maris-hinds-parcels --source-name 'MARIS Hinds parcels' \
  --jurisdiction hinds_ms --id-field PPIN
```

PPIN is illustrative: verify its semantics and uniqueness for the actual file. Use a jurisdiction appropriate to the source's coverage. Add `--as-of YYYY-MM-DD` only when you know the provider's effective date; otherwise it stays unknown.

By default the importer only upserts supplied records. `--full-snapshot` additionally marks absent records inactive within that source. Use it only for a verified complete dataset, never a filtered extract. Empty full snapshots are rejected. Missing identifiers, duplicate identifiers, invalid geometry, or records lacking both geometry and address fail the import instead of silently dropping records.

Imports stage rows in a transaction and atomically publish data, retirement changes, and success status. Failed imports roll back staged/live changes and retain a failed run. Imports of the same source are serialized. Readers should filter `is_active` and use successful runs for freshness. Retirement does not overwrite the record's last observation time.

A killed process can leave a run marked `running`; the connection closing rolls back its transaction. Reconcile abandoned runs operationally before retrying. A connection failure can also prevent recording the failure status. No live schema is migrated automatically when the MCP server starts.

## Verification

```sh
npm run typecheck
npm run test:db
```

Without `TEST_DATABASE_URL`, transaction-control tests run and the real database integration test is skipped. To run it, use a disposable PostgreSQL database with PostGIS and pg_trgm installed in `public`, then set `TEST_DATABASE_URL` and rerun. The test creates and removes an isolated schema and covers upgrading legacy data, independent source IDs, stable internal IDs, snapshot retirement, duplicate rejection across batches, rollback, and unknown violation counts.

## Drizzle queries

`src/db/schema.ts` maps the tables after migrations 001 and 002. `src/db/client.ts` creates a Drizzle client over a small `pg` pool. Create one client per server process and close it on shutdown; do not create a new pool per request. Importing these modules does not open a connection or run migrations.

```ts
import { and, eq } from "drizzle-orm";
import { createDatabase } from "./src/db/client.js";
import { dataSources, parcels } from "./src/db/schema.js";

const connection = createDatabase(); // DATABASE_URL from your environment
try {
  const records = await connection.db
    .select({ id: parcels.id, address: parcels.normalizedAddress })
    .from(parcels)
    .innerJoin(dataSources, eq(parcels.sourceId, dataSources.id))
    .where(
      and(
        eq(dataSources.sourceKey, "maris-hinds-parcels"),
        eq(parcels.normalizedAddress, "1 MAIN ST"),
        eq(parcels.isActive, true),
      ),
    );
  // PostgreSQL bigint IDs are JS bigint; convert to strings before JSON/MCP output.
  console.log(records.map((row) => ({ ...row, id: row.id.toString() })));
} finally {
  await connection.close();
}
```

Use a direct PostgreSQL or session-pooler URL from Supabase's Connect panel. The importer and migration runner require session affinity because they use session-level advisory locks. Use TLS with certificate verification; the Drizzle client respects the pg connection configuration. The connection check prints no connection string or row contents:

```sh
npm run db:check
# Or explicitly load a local .env file (npm scripts do not load it automatically):
node --env-file=.env --import tsx scripts/check-db.ts
```

The mappings preserve nullable legacy source/run fields and unknown inspection counts. `NewParcel` requires provenance for typed inserts, and database constraints enforce it for every new source record. Timestamp values are strings, numeric money values are decimal strings, and bigint IDs are JavaScript bigint. PostGIS fields are raw EWKB strings; use PostGIS SQL functions such as `ST_AsGeoJSON` for API projections rather than treating them as GeoJSON objects.

SQL files remain the schema authority, including indexes, foreign keys, and NOT VALID constraints. Drizzle is used for typed queries only; Drizzle Kit is deliberately not installed. When changing SQL columns, update the query mappings and run `db:check` against the migrated staging database. The existing bulk importer continues to use SQL, and the MCP portal adapters remain stubs until their data lookups are implemented.
