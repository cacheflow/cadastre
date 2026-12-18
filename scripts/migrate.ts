import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error("DATABASE_URL is required");
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(
    "SELECT pg_advisory_lock(hashtext('property-records-migrations'))",
  );
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text primary key, checksum text not null, applied_at timestamptz not null default now()
  )`);
  const directory = new URL("../db/", import.meta.url);
  const files = (await readdir(directory))
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  const baseline = process.argv.includes("--baseline-initial");
  for (const name of files) {
    const sql = await readFile(new URL(name, directory), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const applied = await client.query(
      "SELECT checksum FROM schema_migrations WHERE name = $1",
      [name],
    );
    if (applied.rowCount) {
      if (applied.rows[0].checksum !== checksum) {
        throw new Error(`Applied migration changed: ${name}`);
      }
      continue;
    }
    if (name === "001_initial_schema.sql") {
      const existing = await client.query(
        "SELECT to_regclass('parcels') AS parcels",
      );
      if (existing.rows[0].parcels && !baseline) {
        throw new Error(
          "Existing schema detected. Verify it matches 001, then use --baseline-initial to record it without rerunning it.",
        );
      }
      if (baseline && !existing.rows[0].parcels) {
        throw new Error("Cannot baseline an absent schema");
      }
    }
    await client.query("BEGIN");
    try {
      if (!(baseline && name === "001_initial_schema.sql")) {
        await client.query(sql);
      }
      await client.query(
        "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
        [name, checksum],
      );
      await client.query("COMMIT");
      console.log(`Applied ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.end();
}
