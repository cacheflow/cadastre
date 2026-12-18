import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

/** Creates a lazy pool; no connection or migration happens during module import. */
export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString?.trim()) {
    throw new Error("DATABASE_URL is required");
  }
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    // TLS is configured by the connection string/pg environment. Do not disable
    // certificate verification here; use the provider CA when required.
  });
  pool.on("error", (error) => {
    // A disconnected idle client is removed by pg. Avoid an unhandled error event.
    console.error("Database idle connection failed:", error.message);
  });
  const db = drizzle({ client: pool, schema });
  return { db, pool, close: () => pool.end() };
}

export type Database = ReturnType<typeof createDatabase>["db"];
