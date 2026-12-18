import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { createDatabase } from "../src/db/client.js";
import { healthInspections, parcels, permits } from "../src/db/schema.js";

test("database client validates configuration and closes without connecting", async () => {
  assert.throws(() => createDatabase(""), /DATABASE_URL/);
  const connection = createDatabase("postgresql://test:test@localhost:1/test");
  assert.equal(connection.pool.totalCount, 0);
  await connection.close();
});

test("Drizzle preserves large IDs, null legacy provenance, and unknown counts", async () => {
  const client = {
    query: async () => ({ rows: [["9007199254740993", null, null]] }),
  } as unknown as pg.Pool;
  const db = drizzle({ client });
  const [result] = await db
    .select({
      id: healthInspections.id,
      sourceId: healthInspections.sourceId,
      criticalViolations: healthInspections.criticalViolations,
    })
    .from(healthInspections);
  assert.deepEqual(result, {
    id: 9007199254740993n,
    sourceId: null,
    criticalViolations: null,
  });
});

test("money stays an exact decimal string", async () => {
  const client = {
    query: async () => ({ rows: [["999999999999.99"]] }),
  } as unknown as pg.Pool;
  const db = drizzle({ client });
  const [result] = await db
    .select({ cost: permits.estimatedCostUsd })
    .from(permits);
  assert.equal(result.cost, "999999999999.99");
});

test("untrusted address values are query parameters", () => {
  const db = drizzle({ client: {} as pg.Pool });
  const input = "1 MAIN ST'; DROP TABLE parcels; --";
  const query = db
    .select({ id: parcels.id })
    .from(parcels)
    .where(eq(parcels.normalizedAddress, input))
    .toSQL();
  assert.ok(!query.sql.includes(input));
  assert.deepEqual(query.params, [input]);
});
