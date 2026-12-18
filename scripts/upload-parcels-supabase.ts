import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import proj4 from "proj4";
import * as shapefile from "shapefile";

import { normalizeStreetAddress } from "../src/utils/normalizeAddress.js";
import { importParcels, type ParcelRow } from "./parcel-store.js";

async function resolveShpPath(inputPath: string): Promise<string> {
  const resolved = path.resolve(inputPath);
  const info = await stat(resolved);
  if (!info.isDirectory()) {
    return resolved;
  }

  const findFirstShp = async (dir: string): Promise<string | null> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nested = await findFirstShp(full);
        if (nested) {
          return nested;
        }
      } else if (entry.name.toLowerCase().endsWith(".shp")) {
        return full;
      }
    }
    return null;
  };

  const found = await findFirstShp(resolved);
  if (!found) {
    throw new Error(`No .shp file found inside directory: ${resolved}`);
  }
  return found;
}

interface ParsedArgs {
  shpPath: string;
  jurisdiction: string;
  sourceName: string;
  sourceKey: string;
  idField: string;
  fullSnapshot: boolean;
  asOfDate: string;
  inspectOnly: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  let shpPath = "";
  let jurisdiction = "jackson_ms";
  let sourceKey = "";
  let idField = "";
  let fullSnapshot = false;
  let sourceName = "";
  let asOfDate = "";
  let inspectOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--inspect") {
      inspectOnly = true;
    } else if (arg === "--full-snapshot") {
      fullSnapshot = true;
    } else if (arg === "--source-key" && argv[i + 1]) {
      sourceKey = argv[++i];
    } else if (arg === "--id-field" && argv[i + 1]) {
      idField = argv[++i];
    } else if (arg === "--jurisdiction" && argv[i + 1]) {
      jurisdiction = argv[++i];
    } else if (arg === "--source-name" && argv[i + 1]) {
      sourceName = argv[++i];
    } else if (arg === "--as-of" && argv[i + 1]) {
      asOfDate = argv[++i];
    } else if (!arg.startsWith("--") && !shpPath) {
      shpPath = path.resolve(arg);
    }
  }

  if (!shpPath) {
    throw new Error(
      "Usage: tsx scripts/upload-parcels-supabase.ts <path/to/file.shp> [--jurisdiction jackson_ms] [--inspect]",
    );
  }

  if (!inspectOnly && (!sourceKey.trim() || !idField.trim())) {
    throw new Error(
      "--source-key and --id-field are required; choose a stable dataset key and a verified stable parcel identifier field",
    );
  }
  if (
    asOfDate &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ||
      Number.isNaN(Date.parse(asOfDate)) ||
      new Date(asOfDate).toISOString().slice(0, 10) !== asOfDate)
  ) {
    throw new Error("--as-of must be a valid YYYY-MM-DD date");
  }
  sourceName = sourceName.trim() || sourceKey;
  return {
    shpPath,
    jurisdiction,
    sourceName,
    sourceKey,
    idField,
    fullSnapshot,
    asOfDate,
    inspectOnly,
  };
}

function pickField(
  props: Record<string, unknown>,
  candidates: string[],
): string | null {
  const byUpper = new Map<string, unknown>();
  for (const [k, v] of Object.entries(props)) {
    byUpper.set(k.toUpperCase(), v);
  }
  for (const key of candidates) {
    const val = byUpper.get(key.toUpperCase());
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str.length > 0) {
        return str;
      }
    }
  }
  return null;
}

function normalizeAddress(raw: string | null): string | null {
  return normalizeStreetAddress(raw);
}

function reprojectRing(
  ring: number[][],
  transform: (coord: [number, number]) => [number, number],
): number[][] {
  return ring.map((pt) => {
    const [lng, lat] = transform([pt[0], pt[1]]);
    return [lng, lat];
  });
}

function reprojectGeometryToWgs84(
  geometry: GeoJSON.Geometry | null,
  transform: ((coord: [number, number]) => [number, number]) | null,
): GeoJSON.Geometry | null {
  if (!geometry || !transform) {
    return geometry;
  }

  if (geometry.type === "Polygon") {
    return {
      type: "Polygon",
      coordinates: geometry.coordinates.map((ring) =>
        reprojectRing(ring, transform),
      ),
    };
  }
  if (geometry.type === "MultiPolygon") {
    return {
      type: "MultiPolygon",
      coordinates: geometry.coordinates.map((poly) =>
        poly.map((ring) => reprojectRing(ring, transform)),
      ),
    };
  }
  return geometry;
}

async function loadReprojector(shpPath: string): Promise<{
  prjWkt: string | null;
  transform: ((coord: [number, number]) => [number, number]) | null;
}> {
  const prjPath = shpPath.replace(/\.shp$/i, ".prj");
  try {
    const prjWkt = (await readFile(prjPath, "utf8")).trim();
    if (!prjWkt) {
      return { prjWkt: null, transform: null };
    }

    // Already geographic WGS84
    if (prjWkt.includes("WGS_1984") && prjWkt.startsWith("GEOGCS")) {
      return { prjWkt, transform: null };
    }

    const converter = proj4(prjWkt, "EPSG:4326");
    return {
      prjWkt,
      transform: (coord) => converter.forward(coord),
    };
  } catch {
    console.warn(
      `Warning: no .prj file found at ${prjPath}; assuming coordinates are already EPSG:4326.`,
    );
    return { prjWkt: null, transform: null };
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  const shpPath = await resolveShpPath(parsed.shpPath);
  const {
    jurisdiction,
    sourceName,
    sourceKey,
    idField,
    fullSnapshot,
    asOfDate,
    inspectOnly,
  } = parsed;

  const { prjWkt, transform } = await loadReprojector(shpPath);
  console.log(`Shapefile: ${shpPath}`);
  console.log(
    `Projection: ${prjWkt ? `${prjWkt.slice(0, 90)}...` : "none (assuming EPSG:4326)"}`,
  );

  const source = await shapefile.open(shpPath);

  if (inspectOnly) {
    console.log("\nFirst 3 feature attribute records:");
    for (let i = 0; i < 3; i++) {
      const next = await source.read();
      if (next.done) {
        break;
      }
      const reprojected = reprojectGeometryToWgs84(
        next.value.geometry as GeoJSON.Geometry | null,
        transform,
      );
      console.log(`\n--- Record #${i + 1} ---`);
      console.log("Properties:", next.value.properties);
      console.log(
        "Sample WGS84 coord:",
        reprojected?.type === "Polygon"
          ? reprojected.coordinates[0]?.[0]
          : reprojected?.type === "MultiPolygon"
            ? reprojected.coordinates[0]?.[0]?.[0]
            : null,
      );
    }
    return;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required (copy your Supabase Postgres connection string).",
    );
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false },
  });

  const client = await pool.connect();

  async function* rows(): AsyncGenerator<ParcelRow> {
    let rowNumber = 0;
    while (true) {
      const next = await source.read();
      if (next.done) {
        break;
      }

      const props = (next.value.properties ?? {}) as Record<string, unknown>;
      rowNumber++;
      const parcelId = pickField(props, [idField]);
      if (!parcelId) {
        throw new Error(
          `Missing ${idField} at input row ${rowNumber}; import rejected`,
        );
      }

      const rawAddress = pickField(props, [
        "SITEADD",
        "SITEADDR",
        "SITE_ADDR",
        "PROP_ADDR",
        "PHYSICAL",
        "PHYS_ADDR",
        "ADDRESS",
        "ADDR",
        "STREETADDR",
        "LOC_ADDR",
      ]);

      const city = pickField(props, [
        "SCITY",
        "SITECITY",
        "SITE_CITY",
        "CITY",
        "MUNICIP",
        "MUNI",
      ]);

      const zip = pickField(props, [
        "SZIP",
        "SITEZIP",
        "SITE_ZIP",
        "ZIP",
        "ZIPCODE",
      ]);

      const ownerName = pickField(props, [
        "OWNNAME",
        "OWNER",
        "OWNER1",
        "OWNER_NAME",
        "OWN_NAME",
        "NAME",
      ]);

      const landUse = pickField(props, [
        "ZONING",
        "TAXSTATUS",
        "LANDUSE",
        "LAND_USE",
        "CLASS",
        "PROP_CLASS",
        "USE_DESC",
      ]);

      const reprojected = reprojectGeometryToWgs84(
        next.value.geometry as GeoJSON.Geometry | null,
        transform,
      );

      const geomJson =
        reprojected &&
        (reprojected.type === "Polygon" || reprojected.type === "MultiPolygon")
          ? JSON.stringify(reprojected)
          : null;

      if (!geomJson && !rawAddress) {
        throw new Error(
          `Parcel ${parcelId} has neither polygon geometry nor an address`,
        );
      }

      yield {
        jurisdiction,
        parcelId,
        rawAddress,
        normalizedAddress: normalizeAddress(rawAddress),
        city,
        state: "MS",
        zip,
        ownerName,
        landUse,
        geomJson,
        rawPayload: JSON.stringify(props),
      };
    }
  }
  try {
    const count = await importParcels(
      client,
      {
        sourceKey,
        sourceName,
        jurisdiction,
        asOfDate: asOfDate || null,
        fullSnapshot,
      },
      rows(),
    );
    console.log(`Published ${count} parcels.`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
