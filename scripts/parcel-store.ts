import type pg from "pg";

export interface ParcelRow {
  jurisdiction: string;
  parcelId: string;
  rawAddress: string | null;
  normalizedAddress: string | null;
  city: string | null;
  state: string;
  zip: string | null;
  ownerName: string | null;
  landUse: string | null;
  geomJson: string | null;
  rawPayload: string;
}

async function flushBatch(client: pg.PoolClient, batch: ParcelRow[]) {
  if (batch.length === 0) {
    return;
  }

  const rows = batch;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((row, idx) => {
    const base = idx * 11;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, ` +
        `CASE WHEN $${base + 10}::text IS NULL THEN NULL ELSE ST_Centroid(ST_Multi(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($${base + 10}), 4326))))::geography END, ` +
        `CASE WHEN $${base + 10}::text IS NULL THEN NULL ELSE ST_Multi(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($${base + 10}), 4326))) END, ` +
        `$${base + 11}::jsonb, now())`,
    );
    values.push(
      row.jurisdiction,
      row.parcelId,
      row.rawAddress,
      row.normalizedAddress,
      row.city,
      row.state,
      row.zip,
      row.ownerName,
      row.landUse,
      row.geomJson,
      row.rawPayload,
    );
  });

  await client.query(
    `
    INSERT INTO parcel_stage (
      jurisdiction, parcel_id, raw_address, normalized_address,
      city, state, zip, owner_name, land_use,
      centroid, geom, raw_payload, updated_at
    )
    VALUES ${placeholders.join(",\n")}
    `,
    values,
  );
}

export interface ImportOptions {
  sourceKey: string;
  sourceName: string;
  jurisdiction: string;
  asOfDate: string | null;
  fullSnapshot: boolean;
}

/** One transaction publishes records and run success together. A failed run remains visible. */
export async function importParcels(
  client: pg.PoolClient,
  options: ImportOptions,
  rows: AsyncIterable<ParcelRow>,
): Promise<number> {
  const { sourceKey, sourceName, jurisdiction, asOfDate, fullSnapshot } =
    options;
  // Serialize imports of a source, including registration and failure reporting.
  await client.query("SELECT pg_advisory_lock(hashtext($1))", [
    `parcels:${sourceKey}`,
  ]);
  let runId: string | undefined;
  try {
    const source = await client.query(
      `
      INSERT INTO data_sources (source_key, name, jurisdiction, dataset_kind)
      VALUES ($1, $2, $3, 'parcels')
      ON CONFLICT (source_key) DO UPDATE SET name = EXCLUDED.name
        WHERE data_sources.jurisdiction = EXCLUDED.jurisdiction AND data_sources.dataset_kind = 'parcels'
      RETURNING id`,
      [sourceKey, sourceName, jurisdiction],
    );
    if (!source.rowCount) {
      throw new Error(
        "Source key belongs to a different jurisdiction or dataset",
      );
    }
    const sourceId = source.rows[0].id;
    const run = await client.query(
      `
      INSERT INTO ingestion_runs (source_id, jurisdiction, dataset_kind, source_name, as_of_date, import_mode)
      VALUES ($1, $2, 'parcels', $3, $4, $5) RETURNING id`,
      [
        sourceId,
        jurisdiction,
        sourceName,
        asOfDate,
        fullSnapshot ? "snapshot" : "upsert",
      ],
    );
    runId = run.rows[0].id;
    await client.query("BEGIN");
    try {
      // CTAS intentionally omits live-table constraints/defaults. A primary key rejects
      // duplicate source IDs both within a batch and across batches.
      await client.query(`CREATE TEMP TABLE parcel_stage ON COMMIT DROP AS
        SELECT jurisdiction, parcel_id, raw_address, normalized_address, city, state, zip,
          owner_name, land_use, centroid, geom, raw_payload, updated_at FROM parcels WITH NO DATA`);
      await client.query(
        "ALTER TABLE parcel_stage ADD PRIMARY KEY (parcel_id)",
      );
      let count = 0;
      let batch: ParcelRow[] = [];
      for await (const row of rows) {
        if (!row.parcelId.trim() || row.jurisdiction !== jurisdiction) {
          throw new Error("Invalid parcel identity or jurisdiction");
        }
        batch.push(row);
        count++;
        if (batch.length === 500) {
          await flushBatch(client, batch);
          batch = [];
        }
      }
      await flushBatch(client, batch);
      if (fullSnapshot && count === 0) {
        throw new Error("Refusing to publish an empty full snapshot");
      }
      await client.query(
        `INSERT INTO parcels (
        jurisdiction, parcel_id, raw_address, normalized_address, city, state, zip,
        owner_name, land_use, centroid, geom, raw_payload, updated_at,
        source_id, ingestion_run_id, first_seen_at, last_seen_at, is_active
      ) SELECT jurisdiction, parcel_id, raw_address, normalized_address, city, state, zip,
        owner_name, land_use, centroid, geom, raw_payload, now(), $1, $2, now(), now(), true
        FROM parcel_stage
      ON CONFLICT (source_id, parcel_id) DO UPDATE SET
        raw_address = EXCLUDED.raw_address, normalized_address = EXCLUDED.normalized_address,
        city = EXCLUDED.city, state = EXCLUDED.state, zip = EXCLUDED.zip,
        owner_name = EXCLUDED.owner_name, land_use = EXCLUDED.land_use,
        centroid = EXCLUDED.centroid, geom = EXCLUDED.geom, raw_payload = EXCLUDED.raw_payload,
        updated_at = now(), last_seen_at = now(), ingestion_run_id = EXCLUDED.ingestion_run_id,
        is_active = true`,
        [sourceId, runId],
      );
      if (fullSnapshot) {
        await client.query(
          `UPDATE parcels SET is_active = false, updated_at = now()
          WHERE source_id = $1 AND is_active
            AND NOT EXISTS (SELECT 1 FROM parcel_stage s WHERE s.parcel_id = parcels.parcel_id)`,
          [sourceId],
        );
      }
      await client.query(
        `UPDATE ingestion_runs SET status = 'succeeded', completed_at = clock_timestamp(),
        row_count = $2 WHERE id = $1`,
        [runId, count],
      );
      await client.query("COMMIT");
      return count;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (runId) {
      // If COMMIT succeeded but its acknowledgement was lost, do not relabel success.
      await client.query(
        `UPDATE ingestion_runs SET status = 'failed', completed_at = clock_timestamp(),
        error_message = $2 WHERE id = $1 AND status = 'running'`,
        [runId, error instanceof Error ? error.message : String(error)],
      );
    }
    throw error;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [
      `parcels:${sourceKey}`,
    ]);
  }
}
