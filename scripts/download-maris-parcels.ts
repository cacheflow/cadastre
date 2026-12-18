import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_BASE_URL =
  "https://maris.mississippi.edu/MARISdata/Parcels/MS_CountyParcels_2024_zips/";
const OUT_DIR = path.resolve(process.cwd(), "data", "maris");

function parseArgs(argv: string[]) {
  const counties: string[] = [];
  let downloadAll = false;
  let force = false;
  let baseUrl = DEFAULT_BASE_URL;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") {
      downloadAll = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--dir-url" && argv[i + 1]) {
      baseUrl = argv[++i];
      if (!baseUrl.endsWith("/")) {
        baseUrl += "/";
      }
    } else if (!arg.startsWith("--")) {
      counties.push(arg.trim().toUpperCase().replace(/\s+/g, "_"));
    }
  }

  // Default to Hinds County (City of Jackson). Note: JACKSON county is on the Gulf Coast!
  if (!downloadAll && counties.length === 0) {
    counties.push("HINDS");
  }

  return { counties, downloadAll, force, baseUrl };
}

async function listAvailableZips(baseUrl: string): Promise<string[]> {
  const res = await fetch(baseUrl, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch MARIS listing (${res.status}): ${baseUrl}`,
    );
  }
  const html = await res.text();
  const matches = [...html.matchAll(/HREF="([^"]+\.zip)"/gi)];
  return matches.map((m) => path.basename(m[1]));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status}): ${url}`);
  }
  const totalBytes = Number(res.headers.get("content-length") ?? 0);
  const totalMb =
    totalBytes > 0
      ? `${(totalBytes / 1_048_576).toFixed(1)} MB`
      : "unknown size";
  console.log(`Downloading ${path.basename(destPath)} (${totalMb})...`);

  await pipeline(
    Readable.fromWeb(
      res.body as unknown as import("node:stream/web").ReadableStream,
    ),
    createWriteStream(destPath),
  );
}

async function findShapefiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await findShapefiles(full)));
    } else if (entry.name.toLowerCase().endsWith(".shp")) {
      results.push(full);
    }
  }
  return results;
}

async function main() {
  const { counties, downloadAll, force, baseUrl } = parseArgs(
    process.argv.slice(2),
  );

  await mkdir(OUT_DIR, { recursive: true });

  console.log(`Listing zips from ${baseUrl}`);
  const allZips = await listAvailableZips(baseUrl);
  if (allZips.length === 0) {
    throw new Error("No .zip files found at MARIS URL.");
  }

  const targets = downloadAll
    ? allZips
    : counties.map((county) => {
        const hit = allZips.find((z) =>
          z.toUpperCase().includes(`_${county}_`),
        );
        if (!hit) {
          throw new Error(
            `No zip matched county "${county}". Available sample: ${allZips.slice(0, 5).join(", ")}`,
          );
        }
        return hit;
      });

  console.log(
    `Matched ${targets.length} county archive(s): ${targets.join(", ")}`,
  );

  for (const zipName of targets) {
    const zipUrl = new URL(zipName, baseUrl).toString();
    const zipPath = path.join(OUT_DIR, zipName);
    const extractDir = path.join(OUT_DIR, zipName.replace(/\.zip$/i, ""));

    if (force || !(await exists(zipPath))) {
      await downloadFile(zipUrl, zipPath);
    } else {
      console.log(`Skipping download (already exists): ${zipPath}`);
    }

    await mkdir(extractDir, { recursive: true });
    console.log(`Extracting to ${extractDir}...`);
    await execFileAsync("unzip", ["-o", "-q", zipPath, "-d", extractDir]);

    const shps = await findShapefiles(extractDir);
    for (const shp of shps) {
      console.log(`Ready shapefile: ${shp}`);
    }
  }

  console.log(
    "\nDone! Next step: inspect or upload with scripts/upload-parcels-supabase.ts",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
