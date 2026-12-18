import type pg from "pg";

export interface HealthInspectionRow {
  jurisdiction: string;
  externalId: string;
  businessName: string;
  rawAddress: string | null;
  normalizedAddress: string | null;
  inspectedAt: string | null;
  gradeOrScore: string | null;
  criticalViolations: number | null;
  summary: string | null;
  sourceUrl: string | null;
  rawPayload: string;
}

export interface HealthImportOptions {
  sourceKey: string;
  sourceName: string;
  sourceUrl?: string | null;
  jurisdiction: string;
  asOfDate: string | null;
  fullSnapshot: boolean;
}

async function flushBatch(client: pg.PoolClient, batch: HealthInspectionRow[]) {
  if (batch.length === 0) {
    return;
  }

  const values: unknown[] = [];
  const placeholders: string[] = [];

  batch.forEach((row, idx) => {
    const base = idx * 11;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, ` +
        `$${base + 6}::timestamptz, $${base + 7}, $${base + 8}::integer, $${base + 9}, ` +
        `$${base + 10}, $${base + 11}::jsonb, now())`,
    );
    values.push(
      row.jurisdiction,
      row.externalId,
      row.businessName,
      row.rawAddress,
      row.normalizedAddress,
      row.inspectedAt,
      row.gradeOrScore,
      row.criticalViolations,
      row.summary,
      row.sourceUrl,
      row.rawPayload,
    );
  });

  await client.query(
    `
    INSERT INTO health_stage (
      jurisdiction, external_id, business_name, raw_address, normalized_address,
      inspected_at, grade_or_score, critical_violations, summary,
      source_url, raw_payload, ingested_at
    )
    VALUES ${placeholders.join(",\n")}
    `,
    values,
  );
}

/**
 * Atomically stages and publishes health inspection records into Supabase Postgres,
 * mirroring scripts/parcel-store.ts provenance and transactional guarantees.
 */
export async function importHealthInspections(
  client: pg.PoolClient,
  options: HealthImportOptions,
  rows: Iterable<HealthInspectionRow>,
): Promise<number> {
  const {
    sourceKey,
    sourceName,
    sourceUrl = null,
    jurisdiction,
    asOfDate,
    fullSnapshot,
  } = options;

  await client.query("SELECT pg_advisory_lock(hashtext($1))", [
    `health_inspections:${sourceKey}`,
  ]);
  let runId: string | undefined;

  try {
    const source = await client.query(
      `
      INSERT INTO data_sources (source_key, name, jurisdiction, dataset_kind, source_url)
      VALUES ($1, $2, $3, 'health_inspections', $4)
      ON CONFLICT (source_key) DO UPDATE SET
        name = EXCLUDED.name,
        source_url = COALESCE(EXCLUDED.source_url, data_sources.source_url)
      WHERE data_sources.jurisdiction = EXCLUDED.jurisdiction
        AND data_sources.dataset_kind = 'health_inspections'
      RETURNING id
      `,
      [sourceKey, sourceName, jurisdiction, sourceUrl],
    );
    if (!source.rowCount) {
      throw new Error(
        "Source key belongs to a different jurisdiction or dataset",
      );
    }
    const sourceId = source.rows[0].id;

    const run = await client.query(
      `
      INSERT INTO ingestion_runs (
        source_id, jurisdiction, dataset_kind, source_name, source_url, as_of_date, import_mode
      )
      VALUES ($1, $2, 'health_inspections', $3, $4, $5, $6)
      RETURNING id
      `,
      [
        sourceId,
        jurisdiction,
        sourceName,
        sourceUrl,
        asOfDate,
        fullSnapshot ? "snapshot" : "upsert",
      ],
    );
    runId = run.rows[0].id;

    await client.query("BEGIN");
    try {
      await client.query(`
        CREATE TEMP TABLE health_stage ON COMMIT DROP AS
        SELECT jurisdiction, external_id, business_name, raw_address, normalized_address,
          inspected_at, grade_or_score, critical_violations, summary,
          source_url, raw_payload, ingested_at
        FROM health_inspections WITH NO DATA
      `);
      await client.query(
        "ALTER TABLE health_stage ADD PRIMARY KEY (external_id)",
      );

      let count = 0;
      let batch: HealthInspectionRow[] = [];
      for (const row of rows) {
        if (!row.externalId.trim() || row.jurisdiction !== jurisdiction) {
          throw new Error("Invalid health inspection identity or jurisdiction");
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
        `
        INSERT INTO health_inspections (
          jurisdiction, external_id, business_name, raw_address, normalized_address,
          inspected_at, grade_or_score, critical_violations, summary,
          source_url, raw_payload, ingested_at,
          source_id, ingestion_run_id, first_seen_at, last_seen_at, is_active
        )
        SELECT
          jurisdiction, external_id, business_name, raw_address, normalized_address,
          inspected_at, grade_or_score, critical_violations, summary,
          source_url, raw_payload, now(),
          $1, $2, now(), now(), true
        FROM health_stage
        ON CONFLICT (source_id, external_id) DO UPDATE SET
          business_name = EXCLUDED.business_name,
          raw_address = EXCLUDED.raw_address,
          normalized_address = EXCLUDED.normalized_address,
          inspected_at = EXCLUDED.inspected_at,
          grade_or_score = EXCLUDED.grade_or_score,
          critical_violations = EXCLUDED.critical_violations,
          summary = EXCLUDED.summary,
          source_url = EXCLUDED.source_url,
          raw_payload = EXCLUDED.raw_payload,
          ingested_at = now(),
          last_seen_at = now(),
          ingestion_run_id = EXCLUDED.ingestion_run_id,
          is_active = true
        `,
        [sourceId, runId],
      );

      if (fullSnapshot) {
        await client.query(
          `
          UPDATE health_inspections
          SET is_active = false
          WHERE source_id = $1 AND is_active
            AND NOT EXISTS (
              SELECT 1 FROM health_stage s
              WHERE s.external_id = health_inspections.external_id
            )
          `,
          [sourceId],
        );
      }

      // Opportunistically attach centroid coordinates only for unambiguous,
      // numbered addresses matching both street and locality (ZIP or city)
      // within the same state, so statewide uploads (jurisdiction = 'ms') link
      // cleanly to county parcels (jackson_ms / madison_ms / rankin_ms) without
      // colliding across cities.
      await client.query(
        `
        WITH stage_addrs AS (
          SELECT DISTINCT
            normalized_address,
            upper(btrim(coalesce(raw_payload->'facility'->>'facility_state', 'MS'))) AS facility_state,
            left(btrim(coalesce(raw_payload->'facility'->>'facility_zip', '')), 5) AS facility_zip
          FROM health_stage
          WHERE normalized_address IS NOT NULL
            AND normalized_address ~ '^[0-9]+ '
            AND length(left(btrim(coalesce(raw_payload->'facility'->>'facility_zip', '')), 5)) = 5
        ),
        unique_parcel_centroids AS (
          SELECT
            p.state,
            left(btrim(p.zip), 5) AS zip5,
            p.normalized_address,
            (array_agg(p.centroid))[1] AS centroid
          FROM parcels p
          INNER JOIN stage_addrs s
            ON s.normalized_address = p.normalized_address
           AND s.facility_state = upper(btrim(coalesce(p.state, '')))
           AND s.facility_zip = left(btrim(coalesce(p.zip, '')), 5)
          WHERE p.is_active = true
            AND p.centroid IS NOT NULL
          GROUP BY p.state, left(btrim(p.zip), 5), p.normalized_address
          HAVING COUNT(*) = 1
        )
        UPDATE health_inspections h
        SET location = u.centroid
        FROM unique_parcel_centroids u
        WHERE h.source_id = $1
          AND h.location IS NULL
          AND u.normalized_address = h.normalized_address
          AND u.state = upper(btrim(coalesce(h.raw_payload->'facility'->>'facility_state', 'MS')))
          AND u.zip5 = left(btrim(coalesce(h.raw_payload->'facility'->>'facility_zip', '')), 5)
        `,
        [sourceId],
      );

      await client.query(
        `
        UPDATE ingestion_runs
        SET status = 'succeeded', completed_at = clock_timestamp(), row_count = $2
        WHERE id = $1
        `,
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
      await client.query(
        `
        UPDATE ingestion_runs
        SET status = 'failed', completed_at = clock_timestamp(), error_message = $2
        WHERE id = $1 AND status = 'running'
        `,
        [runId, error instanceof Error ? error.message : String(error)],
      );
    }
    throw error;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [
      `health_inspections:${sourceKey}`,
    ]);
  }
}
