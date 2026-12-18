import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const MSDH_BASE_URL = "https://apps.msdh.ms.gov/food/";
const DEFAULT_PAGE_SIZE = 10_000;
const POLITE_DELAY_MS = 150;
const DEFAULT_CONCURRENCY = 4;
const CHECKPOINT_EVERY = 250;
const MAX_FETCH_ATTEMPTS = 3;
const OUT_DIR = path.resolve(process.cwd(), "data", "msdh");

export interface MsdhInspectionRow {
  ref_number: string;
  encounter_type: string;
  grade: string;
  inspection_date: string;
  inspector: string;
  details_url: string | null;
}

export interface MsdhFacilityRecord {
  pims_id: string | null;
  record_url: string | null;
  facility_name: string;
  facility_city: string;
  facility_street: string;
  facility_state: string;
  facility_zip: string;
  facility_phone: string;
  facility_permit_date: string;
  facility_expire_date: string;
  facility_smoking_status: string;
  inspections?: MsdhInspectionRow[];
}

interface CliArgs {
  city: string;
  countyId: string;
  pageSize: number;
  withInspections: boolean;
  fromFile: string | null;
  concurrency: number;
  limit: number | null;
  outFile: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  let city = "Jackson";
  let countyId = "";
  let pageSize = DEFAULT_PAGE_SIZE;
  let withInspections = false;
  let fromFile: string | null = null;
  let concurrency = DEFAULT_CONCURRENCY;
  let limit: number | null = null;
  let outFile: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") {
      city = "";
      countyId = "";
    } else if (arg === "--city" && argv[i + 1]) {
      city = argv[++i];
    } else if (arg === "--county-id" && argv[i + 1]) {
      countyId = argv[++i];
      city = "";
    } else if (arg === "--page-size" && argv[i + 1]) {
      pageSize = Math.max(1, Number(argv[++i]) || DEFAULT_PAGE_SIZE);
    } else if (arg === "--with-inspections") {
      withInspections = true;
    } else if (arg === "--from-file" && argv[i + 1]) {
      fromFile = path.resolve(argv[++i]);
    } else if (arg === "--concurrency" && argv[i + 1]) {
      concurrency = Math.min(
        8,
        Math.max(1, Number(argv[++i]) || DEFAULT_CONCURRENCY),
      );
    } else if (arg === "--limit" && argv[i + 1]) {
      limit = Math.max(1, Number(argv[++i]) || 0) || null;
    } else if (arg === "--out" && argv[i + 1]) {
      outFile = path.resolve(argv[++i]);
    }
  }

  return {
    city,
    countyId,
    pageSize,
    withInspections,
    fromFile,
    concurrency,
    limit,
    outFile,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchHtml(url: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(30_000),
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 429;
        const err = new Error(`MSDH HTTP ${res.status} for ${url}`);
        if (!retryable || attempt === MAX_FETCH_ATTEMPTS) {
          throw err;
        }
        lastError = err;
      } else {
        const buf = await res.arrayBuffer();
        // MSDH serves Windows-1252 HTML
        return new TextDecoder("windows-1252").decode(buf);
      }
    } catch (err) {
      lastError = err;
      if (attempt === MAX_FETCH_ATTEMPTS) {
        throw err;
      }
    }
    await delay(POLITE_DELAY_MS * attempt * 2);
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Extracts total page count ("1 of N") and the Data Export href from FacilityListing.aspx.
 */
function parseListingMetadata(html: string): {
  currentPage: number;
  totalPages: number;
  exportHref: string | null;
} {
  const footerMatch = html.match(
    /<td[^>]*class="KnockoutFooterTD"[^>]*>([\s\S]*?)<\/td>/i,
  );
  let currentPage = 1;
  let totalPages = 1;
  if (footerMatch) {
    const footerText = stripTags(footerMatch[1]);
    const pageMatch = footerText.match(/(\d+)\s+of\s+(\d+)/i);
    if (pageMatch) {
      currentPage = Number(pageMatch[1]);
      totalPages = Number(pageMatch[2]);
    }
  }

  const exportMatch =
    html.match(/<a[^>]*id="[^"]*FacListingExportLink"[^>]*href="([^"]+)"/i) ??
    html.match(/<a[^>]*href="(FacilityListingExport\.aspx[^"]*)"/i);

  const exportHref = exportMatch ? decodeHtmlEntities(exportMatch[1]) : null;
  return { currentPage, totalPages, exportHref };
}

/**
 * Extracts a map of (name|city|street) -> PimsID from FacilityListing.aspx links
 * so exported rows can still link back to FacilityRecord.aspx?PimsID=...
 */
function parseListingPimsIds(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(html)) !== null) {
    const rowHtml = match[1];
    const pimsMatch = rowHtml.match(
      /href="FacilityRecord\.aspx\?PimsID=(\d+)"/i,
    );
    if (!pimsMatch) {
      continue;
    }

    const cells = [
      ...rowHtml.matchAll(
        /<td[^>]*class="KnockoutDataTD"[^>]*>([\s\S]*?)<\/td>/gi,
      ),
    ].map((c) => stripTags(c[1]));

    if (cells.length >= 3) {
      const key = `${cells[0].toUpperCase()}|${cells[1].toUpperCase()}|${cells[2].toUpperCase()}`;
      map.set(key, pimsMatch[1]);
    }
  }

  return map;
}

/**
 * Parses all 9 columns from FacilityListingExport.aspx (#ExportPanel1 table).
 */
function parseExportTable(
  html: string,
  pimsMap: Map<string, string>,
): MsdhFacilityRecord[] {
  const panelMatch = html.match(
    /<div[^>]*id="ExportPanel1"[^>]*>([\s\S]*?)<\/div>/i,
  );
  const scope = panelMatch ? panelMatch[1] : html;
  const rows: MsdhFacilityRecord[] = [];
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(scope)) !== null) {
    const cells = [
      ...match[1].matchAll(
        /<td[^>]*class="KnockoutDataTD"[^>]*>([\s\S]*?)<\/td>/gi,
      ),
    ].map((c) => stripTags(c[1]));

    if (cells.length < 9) {
      continue;
    }

    const [
      facility_name,
      facility_city,
      facility_street,
      facility_state,
      facility_zip,
      facility_phone,
      facility_permit_date,
      facility_expire_date,
      facility_smoking_status,
    ] = cells;

    const key = `${facility_name.toUpperCase()}|${facility_city.toUpperCase()}|${facility_street.toUpperCase()}`;
    const pims_id = pimsMap.get(key) ?? null;

    rows.push({
      pims_id,
      record_url: pims_id
        ? new URL(
            `FacilityRecord.aspx?PimsID=${pims_id}`,
            MSDH_BASE_URL,
          ).toString()
        : null,
      facility_name,
      facility_city,
      facility_street,
      facility_state,
      facility_zip,
      facility_phone,
      facility_permit_date,
      facility_expire_date,
      facility_smoking_status,
    });
  }

  return rows;
}

/**
 * Parses A/B/C inspection summary rows from FacilityRecord.aspx?PimsID=...
 */
async function fetchFacilityInspections(
  pimsId: string,
): Promise<MsdhInspectionRow[]> {
  const url = new URL(
    `FacilityRecord.aspx?PimsID=${pimsId}`,
    MSDH_BASE_URL,
  ).toString();
  const html = await fetchHtml(url);
  const inspections: MsdhInspectionRow[] = [];

  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(html)) !== null) {
    const rowHtml = match[1];
    if (!/FacilityRecordDetails/i.test(rowHtml)) {
      continue;
    }

    const cells = [
      ...rowHtml.matchAll(
        /<td[^>]*class="KnockoutDataTD"[^>]*>([\s\S]*?)<\/td>/gi,
      ),
    ];
    if (cells.length < 5) {
      continue;
    }

    const detailsHrefMatch = rowHtml.match(
      /href="(FacilityRecordDetails[^"]+)"/i,
    );

    inspections.push({
      ref_number: stripTags(cells[0][1]),
      encounter_type: stripTags(cells[1][1]),
      grade: stripTags(cells[2][1]),
      inspection_date: stripTags(cells[3][1]),
      inspector: stripTags(cells[4][1]),
      details_url: detailsHrefMatch
        ? new URL(
            decodeHtmlEntities(detailsHrefMatch[1]),
            MSDH_BASE_URL,
          ).toString()
        : null,
    });
  }

  return inspections;
}

function buildListingUrl(args: CliArgs, page: number): string {
  const url = new URL("FacilityListing.aspx", MSDH_BASE_URL);
  url.searchParams.set("s_SmokeFreeTypeID", "");
  url.searchParams.set("s_FacilityTypesID", "");
  url.searchParams.set("s_CountyID", args.countyId);
  url.searchParams.set("s_FacilityName", "");
  url.searchParams.set("s_FacilityCity", args.city);
  url.searchParams.set("s_FacilityStreet", "");
  url.searchParams.set("FacListingDir", "Asc");
  url.searchParams.set("FacListingPageSize", String(args.pageSize));
  if (page > 1) {
    url.searchParams.set("FacListingPage", String(page));
  }
  return url.toString();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  let sourceUrl = "";
  let totalPages = 1;
  let facilities: MsdhFacilityRecord[] = [];

  if (args.fromFile) {
    console.log(`Loading existing facility list from ${args.fromFile}...`);
    const existing = JSON.parse(await readFile(args.fromFile, "utf8")) as {
      sourceUrl?: string;
      totalPages?: number;
      facilities?: MsdhFacilityRecord[];
    };
    if (!Array.isArray(existing.facilities)) {
      throw new Error(
        `Invalid --from-file payload (missing facilities[]): ${args.fromFile}`,
      );
    }
    sourceUrl = existing.sourceUrl ?? MSDH_BASE_URL;
    totalPages = existing.totalPages ?? 1;
    facilities = existing.facilities;
    console.log(`Loaded ${facilities.length} facilities from file.`);
  } else {
    // Step 1: Fetch page 1 of FacilityListing.aspx to discover total page count + Data Export link + PimsIDs
    const firstListingUrl = buildListingUrl(args, 1);
    console.log(`Fetching listing page 1: ${firstListingUrl}`);
    const page1ListingHtml = await fetchHtml(firstListingUrl);
    const meta = parseListingMetadata(page1ListingHtml);
    const pimsMap = parseListingPimsIds(page1ListingHtml);
    totalPages = meta.totalPages;

    console.log(
      `Discovered ${meta.totalPages} page(s) at pageSize=${args.pageSize} (PimsIDs on page 1: ${pimsMap.size}).`,
    );

    // Collect PimsIDs from any remaining listing pages
    for (let page = 2; page <= meta.totalPages; page++) {
      await delay(POLITE_DELAY_MS);
      console.log(
        `Fetching listing page ${page}/${meta.totalPages} for PimsIDs...`,
      );
      const listingHtml = await fetchHtml(buildListingUrl(args, page));
      for (const [k, v] of parseListingPimsIds(listingHtml)) {
        pimsMap.set(k, v);
      }
    }

    // Step 2: Follow the Data Export link (FacilityListingExport.aspx) across all pages
    const exportBaseUrl = meta.exportHref
      ? new URL(meta.exportHref, MSDH_BASE_URL)
      : new URL("FacilityListingExport.aspx", MSDH_BASE_URL);

    exportBaseUrl.searchParams.set("FacListingPageSize", String(args.pageSize));
    if (args.city) {
      exportBaseUrl.searchParams.set("s_FacilityCity", args.city);
    }
    if (args.countyId) {
      exportBaseUrl.searchParams.set("s_CountyID", args.countyId);
    }
    sourceUrl = exportBaseUrl.toString();

    for (let page = 1; page <= meta.totalPages; page++) {
      if (page > 1) {
        await delay(POLITE_DELAY_MS);
      }
      const pageExportUrl = new URL(exportBaseUrl.toString());
      if (page > 1) {
        pageExportUrl.searchParams.set("FacListingPage", String(page));
      }
      console.log(
        `Scraping Data Export page ${page}/${meta.totalPages}: ${pageExportUrl.toString()}`,
      );
      const exportHtml = await fetchHtml(pageExportUrl.toString());
      const pageRows = parseExportTable(exportHtml, pimsMap);
      console.log(`  -> parsed ${pageRows.length} facilities`);
      facilities.push(...pageRows);
    }
  }

  const finalFacilities = args.limit
    ? facilities.slice(0, args.limit)
    : facilities;

  await mkdir(OUT_DIR, { recursive: true });
  const slug = args.city
    ? args.city.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    : args.countyId
      ? `county-${args.countyId}`
      : "all-ms";
  const outPath =
    args.outFile ??
    args.fromFile ??
    path.join(OUT_DIR, `msdh-facilities-${slug}.json`);

  let failedFacilities = 0;
  let saveChain: Promise<void> = Promise.resolve();
  const saveSnapshot = () => {
    saveChain = saveChain.then(async () => {
      const tmpPath = `${outPath}.tmp`;
      const body = JSON.stringify(
        {
          scrapedAt: new Date().toISOString(),
          sourceUrl,
          totalPages,
          count: finalFacilities.length,
          failedFacilities,
          facilities: finalFacilities,
        },
        null,
        finalFacilities.length > 2_000 ? 0 : 2,
      );
      await writeFile(tmpPath, body, "utf8");
      await rename(tmpPath, outPath);
    });
    return saveChain;
  };

  // Step 3 (optional): Fetch A/B/C inspection grades from FacilityRecord.aspx?PimsID=...
  if (args.withInspections) {
    const alreadyHydrated = finalFacilities.filter((f) =>
      Array.isArray(f.inspections),
    ).length;
    const pendingIndices: number[] = [];
    for (let i = 0; i < finalFacilities.length; i++) {
      const f = finalFacilities[i];
      if (!Array.isArray(f.inspections) && f.pims_id) {
        pendingIndices.push(i);
      }
    }

    console.log(
      `\nFetching inspection grades for ${pendingIndices.length} pending facilities ` +
        `(${alreadyHydrated} already hydrated, concurrency=${args.concurrency})...`,
    );

    let nextPos = 0;
    let processedNow = 0;

    const worker = async () => {
      while (true) {
        const pos = nextPos++;
        if (pos >= pendingIndices.length) {
          return;
        }
        const f = finalFacilities[pendingIndices[pos]];
        try {
          f.inspections = await fetchFacilityInspections(f.pims_id!);
        } catch (err) {
          failedFacilities++;
          console.warn(
            `  ! Failed PimsID=${f.pims_id} (${f.facility_name}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        processedNow++;
        if (
          processedNow % 100 === 0 ||
          processedNow === pendingIndices.length
        ) {
          console.log(
            `  -> hydrated ${alreadyHydrated + processedNow}/${finalFacilities.length} (session: ${processedNow}/${pendingIndices.length}, failed: ${failedFacilities})`,
          );
        }
        if (processedNow % CHECKPOINT_EVERY === 0) {
          await saveSnapshot();
        }
        await delay(POLITE_DELAY_MS);
      }
    };

    await Promise.all(
      Array.from(
        { length: Math.min(args.concurrency, pendingIndices.length) },
        () => worker(),
      ),
    );
  }

  await saveSnapshot();

  console.log(
    `\nSaved ${finalFacilities.length} facilities to ${outPath} (failed: ${failedFacilities})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
