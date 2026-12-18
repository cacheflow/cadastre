import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { importParcels, type ParcelRow } from "./parcel-store.js";

const options = {
  sourceKey: "test-parcels",
  sourceName: "Test",
  jurisdiction: "test",
  asOfDate: null,
  fullSnapshot: false,
};
const parcel = (id: string): ParcelRow => ({
  jurisdiction: "test",
  parcelId: id,
  rawAddress: "1 Main St",
  normalizedAddress: "1 MAIN ST",
  city: null,
  state: "MS",
  zip: null,
  ownerName: null,
  landUse: null,
  geomJson: null,
  rawPayload: "{}",
});
async function* rows(...ids: string[]) {
  for (const id of ids) {
    yield parcel(id);
  }
}
function recorder() {
  const calls: { sql: string; values?: unknown[] }[] = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      return { rowCount: 1, rows: [{ id: "1" }] };
    },
  } as unknown as pg.PoolClient;
  return { client, calls };
}

test("missing identifiers reject the import without publishing", async () => {
  const { client, calls } = recorder();
  await assert.rejects(importParcels(client, options, rows("")), /identity/);
  assert.ok(calls.some((c) => c.sql === "ROLLBACK"));
  assert.ok(calls.some((c) => c.sql.includes("status = 'failed'")));
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO parcels (")));
});

test("input failure after a staged batch rolls back and records failure", async () => {
  const { client, calls } = recorder();
  async function* broken() {
    for (let i = 0; i < 501; i++) {
      yield parcel(String(i));
    }
    throw new Error("truncated source");
  }
  await assert.rejects(
    importParcels(client, options, broken()),
    /truncated source/,
  );
  assert.ok(calls.some((c) => c.sql.includes("INSERT INTO parcel_stage")));
  assert.ok(calls.some((c) => c.sql === "ROLLBACK"));
  assert.ok(!calls.some((c) => c.sql === "COMMIT"));
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO parcels (")));
  assert.ok(calls.at(-1)?.sql.includes("pg_advisory_unlock"));
});

test("empty full snapshots cannot retire all records", async () => {
  const { client, calls } = recorder();
  await assert.rejects(
    importParcels(client, { ...options, fullSnapshot: true }, rows()),
    /empty full snapshot/,
  );
  assert.ok(!calls.some((c) => c.sql.includes("SET is_active = false")));
});

test("ordinary upserts never retire missing records", async () => {
  const { client, calls } = recorder();
  assert.equal(await importParcels(client, options, rows("1", "2")), 2);
  assert.ok(!calls.some((c) => c.sql.includes("SET is_active = false")));
  assert.ok(calls.some((c) => c.sql === "COMMIT"));
});

// Uses only TEST_DATABASE_URL. Creates and removes an isolated schema; never uses DATABASE_URL.
// Requires PostGIS and pg_trgm installed in public in a disposable test database.
test(
  "migration and ingestion preserve source identity and atomic snapshots",
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async () => {
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    });
    const client = await pool.connect();
    const schema = `parcel_test_${process.pid}_${Date.now()}`;
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}, public`);
      await client.query(
        await readFile(
          new URL("../db/001_initial_schema.sql", import.meta.url),
          "utf8",
        ),
      );
      await client.query(
        "INSERT INTO parcels (jurisdiction, parcel_id) VALUES ('test', 'legacy')",
      );
      await client.query(
        "INSERT INTO health_inspections (jurisdiction, external_id, business_name) VALUES ('test', 'legacy', 'Cafe')",
      );
      await client.query("BEGIN");
      await client.query(
        await readFile(
          new URL(
            "../db/002_source_identity_and_ingestion.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      await client.query("COMMIT");
      const legacy = await client.query(
        "SELECT source_id, first_seen_at FROM parcels WHERE parcel_id = 'legacy'",
      );
      assert.deepEqual(legacy.rows[0], {
        source_id: null,
        first_seen_at: null,
      });
      await assert.rejects(
        client.query(
          "INSERT INTO parcels (jurisdiction, parcel_id) VALUES ('test', 'unattributed')",
        ),
      );
      await importParcels(client, options, rows("1", "2"));
      const first = await client.query(
        "SELECT id, first_seen_at FROM parcels WHERE parcel_id = '1'",
      );
      await importParcels(
        client,
        { ...options, sourceKey: "other-source" },
        rows("1"),
      );
      assert.equal(
        (await client.query("SELECT * FROM parcels WHERE parcel_id = '1'"))
          .rowCount,
        2,
      );
      await importParcels(
        client,
        { ...options, fullSnapshot: true },
        rows("1"),
      );
      assert.equal(
        (
          await client.query(
            "SELECT is_active FROM parcels WHERE parcel_id = '2'",
          )
        ).rows[0].is_active,
        false,
      );
      assert.equal(
        (
          await client.query(
            "SELECT is_active FROM parcels WHERE parcel_id = 'legacy'",
          )
        ).rows[0].is_active,
        true,
      );
      await importParcels(client, options, rows("2"));
      const after = await client.query(
        "SELECT id, first_seen_at FROM parcels WHERE id = $1",
        [first.rows[0].id],
      );
      assert.deepEqual(after.rows, first.rows);
      async function* duplicateAcrossBatches() {
        for (let i = 0; i < 501; i++) {
          yield parcel(`new-${i}`);
        }
        yield parcel("new-0");
      }
      await assert.rejects(
        importParcels(client, options, duplicateAcrossBatches()),
        /duplicate key/,
      );
      assert.equal(
        (
          await client.query(
            "SELECT * FROM parcels WHERE parcel_id LIKE 'new-%'",
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await client.query(
            "SELECT status FROM ingestion_runs ORDER BY id DESC LIMIT 1",
          )
        ).rows[0].status,
        "failed",
      );
      const run = (
        await client.query(
          "SELECT id, source_id FROM ingestion_runs WHERE status = 'succeeded' LIMIT 1",
        )
      ).rows[0];
      await client.query(
        `INSERT INTO health_inspections (jurisdiction, external_id, business_name, source_id, ingestion_run_id)
      VALUES ('test', 'unknown-count', 'Cafe', $1, $2)`,
        [run.source_id, run.id],
      );
      assert.equal(
        (
          await client.query(
            "SELECT critical_violations FROM health_inspections WHERE external_id = 'unknown-count'",
          )
        ).rows[0].critical_violations,
        null,
      );
      await assert.rejects(
        client.query(
          "UPDATE health_inspections SET critical_violations = -1 WHERE external_id = 'unknown-count'",
        ),
      );
    } finally {
      await client.query("ROLLBACK");
      await client.query("SET search_path TO public");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      client.release();
      await pool.end();
    }
  },
);
