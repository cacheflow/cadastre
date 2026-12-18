import { createDatabase } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";

const connection = createDatabase();
try {
  // Each query validates all mapped columns and permissions without returning data.
  // Run in one transaction so the check sees one database schema version.
  await connection.db.transaction(async (tx) => {
    for (const table of [
      schema.dataSources,
      schema.ingestionRuns,
      schema.parcels,
      schema.permits,
      schema.codeViolations,
      schema.serviceRequests311,
      schema.healthInspections,
    ]) {
      await tx.select().from(table).limit(0);
    }
  });
  console.log("Drizzle connected; all seven table mappings are queryable.");
} finally {
  await connection.close();
}
