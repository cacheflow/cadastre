# cadastre

Barebones keyless multi-city **Building Dossier** MCP server using **stateless Streamable HTTP** (`/mcp`).

## Quick start

```bash
npm install
npm run typecheck
npm run dev
```

The server listens on `http://localhost:3110/mcp` (override with `PORT=...`).

## Smoke test with `curl`

### 1. List tools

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

### 2. Call `building_dossier`

```bash
curl -sS -X POST http://localhost:3110/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "building_dossier",
      "arguments": {
        "address": "350 5th Ave, New York, NY",
        "lookbackMonths": 12
      }
    }
  }'
```

## Architecture

- `src/server.ts` — Express server mounting stateless `StreamableHTTPServerTransport` at `POST /mcp` (and `405` on `GET`/`DELETE` per spec) + `GET /health`.
- `src/mcp.ts` — Per-request `McpServer` factory.
- `src/tools/building.ts` — Tool registrations (`supported_cities`, `building_dossier`, `building_violations`, `building_311`, `building_permits`, `building_health_inspections`) with Zod schemas and `Promise.allSettled` fan-out.
- `src/cities/registry.ts` — Declarative `(city, state)` → portal platform (`socrata` | `arcgis` | `ckan`) registry and stubbed data fetchers ready to swap for live HTTP drivers.
- `src/types.ts` — Canonical `BuildingDossier` and provenance interfaces.
