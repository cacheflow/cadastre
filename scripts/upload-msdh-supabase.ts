import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { normalizeStreetAddress } from "../src/utils/normalizeAddress.js";
import {
  importHealthInspections,
  type HealthInspectionRow,
} from "./health-inspection-store.js";
import type { MsdhFacilityRecord } from "./scrape-msdh-facilities.js";

interface ScrapeFilePayload {
  scrapedAt?: string;
  sourceUrl?: string;
  facilities: MsdhFacilityRecord[];
}

interface CliArgs {
  jsonPath: string;
  jurisdiction: string;
  sourceKey: string;
  sourceName: string;
  asOfDate: string | null;
  fullSnapshot: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  let jsonPath = path.resolve(
    process.cwd(),
    "data/msdh/msdh-facilities-jackson.json",
  );
  let jurisdiction = "jackson_ms";
  let sourceKey = "msdh-jackson-food-inspections";
  let sourceName = "MSDH Food Facility Inspections (Jackson, MS)";
  let asOfDate: string | null = null;
  let fullSnapshot = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--full-snapshot") {
      fullSnapshot = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--jurisdiction" && argv[i + 1]) {
      jurisdiction = argv[++i];
    } else if (arg === "--source-key" && argv[i + 1]) {
      sourceKey = argv[++i];
    } else if (arg === "--source-name" && argv[i + 1]) {
      sourceName = argv[++i];
    } else if (arg === "--as-of" && argv[i + 1]) {
      asOfDate = argv[++i];
    } else if (!arg.startsWith("--")) {
      jsonPath = path.resolve(arg);
    }
  }

  return {
    jsonPath,
    jurisdiction,
    sourceKey,
    sourceName,
    asOfDate,
    fullSnapshot,
    dryRun,
  };
}

function parseUsDateToIso(dateStr: string): string | null {
  const m = dateStr.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) {
    return null;
  }
  const month = m[1].padStart(2, "0");
  const day = m[2].padStart(2, "0");
  const year = m[3];
  const iso = `${year}-${month}-${day}T00:00:00.000Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

function buildRows(
  payload: ScrapeFilePayload,
  jurisdiction: string,
): { rows: HealthInspectionRow[]; facilitiesWithoutInspections: number } {
  const deduped = new Map<string, HealthInspectionRow>();
  let facilitiesWithoutInspections = 0;

  for (const fac of payload.facilities) {
    const inspections = fac.inspections ?? [];
    if (inspections.length === 0) {
      facilitiesWithoutInspections++;
      continue;
    }

    const rawAddress = [
      fac.facility_street,
      fac.facility_city,
      [fac.facility_state?.toUpperCase(), fac.facility_zip]
        .filter(Boolean)
        .join(" "),
    ]
      .filter((part) => part && part.trim().length > 0)
      .join(", ");

    const normalizedAddress = normalizeStreetAddress(fac.facility_street);
    const { inspections: _allInspections, ...facilityMeta } = fac;

    for (const insp of inspections) {
      const externalId = fac.pims_id
        ? `${fac.pims_id}:${insp.ref_number}`
        : `${fac.facility_name}:${insp.ref_number}:${insp.inspection_date}`;

      const summaryParts = [
        insp.encounter_type,
        insp.ref_number ? `Ref #${insp.ref_number}` : "",
        insp.inspector ? `Inspector ${insp.inspector}` : "",
      ].filter(Boolean);

      deduped.set(externalId, {
        jurisdiction,
        externalId,
        businessName: fac.facility_name,
        rawAddress: rawAddress || null,
        normalizedAddress,
        inspectedAt: parseUsDateToIso(insp.inspection_date),
        gradeOrScore: insp.grade || null,
        // Summary table provides A/B/C grade only; leave exact critical count NULL (unknown)
        criticalViolations: null,
        summary: summaryParts.join(" · ") || null,
        sourceUrl: insp.details_url ?? fac.record_url,
        rawPayload: JSON.stringify({
          facility: facilityMeta,
          inspection: insp,
        }),
      });
    }
  }

  return {
    rows: [...deduped.values()],
    facilitiesWithoutInspections,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const content = await readFile(args.jsonPath, "utf8");
  const payload = JSON.parse(content) as ScrapeFilePayload;

  if (!Array.isArray(payload.facilities)) {
    throw new Error(
      `Invalid MSDH scrape JSON (missing facilities[]): ${args.jsonPath}`,
    );
  }

  const { rows, facilitiesWithoutInspections } = buildRows(
    payload,
    args.jurisdiction,
  );

  console.log(
    `Loaded ${payload.facilities.length} facilities -> ${rows.length} inspection rows ` +
      `(${facilitiesWithoutInspections} facilities had no inspection rows).`,
  );

  if (rows.length === 0) {
    throw new Error(
      "No inspection rows found in JSON. Re-run `npm run msdh:scrape -- --city Jackson --with-inspections` first.",
    );
  }

  if (args.dryRun) {
    console.log(
      "Dry run sample (first 3 rows):",
      JSON.stringify(rows.slice(0, 3), null, 2),
    );
    return;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required (use your Supabase Session Pooler connection string).",
    );
  }

  const asOfDate =
    args.asOfDate ??
    (payload.scrapedAt
      ? payload.scrapedAt.slice(0, 10)
      : new Date().toISOString().slice(0, 10));

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false },
  });
  const client = await pool.connect();

  try {
    const count = await importHealthInspections(
      client,
      {
        sourceKey: args.sourceKey,
        sourceName: args.sourceName,
        sourceUrl:
          payload.sourceUrl ??
          "https://apps.msdh.ms.gov/food/FacilityListing.aspx",
        jurisdiction: args.jurisdiction,
        asOfDate,
        fullSnapshot: args.fullSnapshot,
      },
      rows,
    );
    console.log(`Published ${count} health inspection rows into Supabase.`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
