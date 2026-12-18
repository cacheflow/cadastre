# cadastre

An MCP server that takes a US street address and pulls together what public records say about the property: flood zone, drinking water system, parcel/ownership data, and local inspections.

Federal layers run live nationwide with no API keys. For cities that don't expose public open-data APIs (starting with **Jackson / Hinds County, MS**), local records are stored in PostgreSQL + PostGIS. Exposed over stateless Streamable HTTP at `POST /mcp`.

## What's wired up

| Layer                        | Coverage                   | Source                                                                                                                                        | Requires DB |
| ---------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| **Geocoding**                | US                         | US Census Geocoder, with fallback to local `parcels` centroids and OpenStreetMap Nominatim (+ Census coordinate lookup for county FIPS/tract) | No          |
| **Flood risk**               | US                         | FEMA NFHL Layer 28 (`S_Fld_Haz_Ar`)                                                                                                           | No          |
| **Drinking water**           | US                         | EPA Envirofacts SDWIS (active Community Water System + health-based violations)                                                               | No          |
| **Parcels**                  | Hinds County, MS (`28049`) | MARIS 2024 county parcel shapefile                                                                                                            | Yes         |
| **Health inspections**       | Jackson, MS                | MSDH food facility A/B/C inspection history                                                                                                   | Yes         |
| **Violations, 311, Permits** | Schema + queries ready     | Returns `unsupported` until data is ingested for the jurisdiction                                                                             | Yes         |

Without `DATABASE_URL`, the server still runs fine and returns the federal layers for any US address.

## Tools

- `get_address` — full address report (fans out in parallel with `Promise.allSettled`)
- `get_supported_cities` — supported jurisdictions and active layers
- `get_parcel` — parcel ID, owner, land use, acreage, and assessed values
- `get_flood_risk` — FEMA flood zone, SFHA flag, risk level, and Base Flood Elevation
- `get_water_system` — primary EPA SDWIS water system and health-based violations
- `get_health_inspections` — food facility inspection grades and history
- `get_violations` — housing/building code violations (`open` or `all`)
- `get_311_complaints` — 311 service requests over `lookbackMonths`
- `get_permits` — building permits

## Running locally

```bash
npm install
npm run typecheck
npm run dev
```

Listens on `http://localhost:3110/mcp` (override with `PORT`) and serves `GET /health`.

To include local Postgres/PostGIS layers, point `DATABASE_URL` at a direct Postgres or Supabase Session Pooler connection string:

```bash
export DATABASE_URL="postgresql://..."
npm run db:migrate
npm run db:check
npm run dev
```

## Quick `curl` checks

List tools:

```bash
curl -sS -X POST http://localhost:3110/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'
```

Look up an address:

```bash
curl -sS -X POST http://localhost:3110/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "get_address",
      "arguments": {
        "address": "1519 Cox Street, Jackson, MS 39204",
        "lookbackMonths": 12
      }
    }
  }'
```

## Loading local data (Jackson / Hinds County, MS)

Imports stage into temp tables, serialize per source with Postgres advisory locks, and record runs in `data_sources` + `ingestion_runs`. A local dataset stays `unsupported` at query time until at least one run succeeds, so an empty table doesn't look like "0 violations found." See [`db/README.md`](./db/README.md) for migration rules and schema details.

Parcels (MARIS 2024 Hinds County):

```bash
npm run parcels:download
npm run parcels:upload -- data/maris/MDEQ_HINDS_PARCELS_24 --inspect
npm run parcels:upload -- data/maris/MDEQ_HINDS_PARCELS_24 \
  --jurisdiction jackson_ms \
  --source-key maris_hinds_2024 \
  --id-field PARNO \
  --as-of 2024-12-31 \
  --full-snapshot
```

Food inspections (MSDH Jackson):

```bash
npm run msdh:scrape -- --city Jackson --with-inspections
npm run msdh:upload -- --dry-run
npm run msdh:upload -- --full-snapshot
```

## Layout

- `src/server.ts` — Express app mounting stateless `StreamableHTTPServerTransport` at `POST /mcp` (`405` on `GET`/`DELETE`) and `GET /health`
- `src/mcp.ts` — per-request `McpServer` factory
- `src/tools/` — tool schemas and handlers
- `src/geocoder.ts` — Census → local parcel → Nominatim geocoder with street-name mismatch checks
- `src/federal/` — FEMA NFHL (`fema.ts`) and EPA SDWIS (`epa.ts`) clients
- `src/cities/registry.ts` — city and `countyFips` routing with `city` vs. `county` dataset scoping
- `src/db/` — Drizzle schema (`schema.ts`), pooled `pg` client (`client.ts`), and PostGIS queries (`queries.ts`)
- `db/` — numbered SQL migrations (source of truth for schema) and `db/README.md`
- `scripts/` — migrations, MARIS parcel downloader/importer, MSDH scraper/importer, and DB tests

## Checks

```bash
npm run typecheck
npm run test:db
```
