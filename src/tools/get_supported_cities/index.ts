import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CITY_REGISTRY } from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetSupportedCitiesArgsSchema = z.object({});

export const getSupportedCitiesHandler = async (): Promise<CallToolResult> => {
  const cities = CITY_REGISTRY.map((c) => ({
    id: c.id,
    name: c.name,
    state: c.state,
    datasets: Object.entries(c.datasets).map(([kind, cfg]) => ({
      kind,
      platform: cfg?.platform,
      portalHost: cfg?.portalHost,
      datasetId: cfg?.datasetId,
    })),
  }));

  return toToolResult({
    nationwideLayers: [
      "us_census_geocoder",
      "fema_nfhl_flood_zone",
      "epa_sdwis_water_system",
    ],
    cities,
  });
};

export const getSupportedCities: ToolDefinition = {
  name: "get_supported_cities",
  title: "List supported cities",
  description:
    "Returns the cities and municipal dataset adapters supported by this server (311, violations, permits, health inspections). Nationwide federal flood data works for any US address.",
  schema: GetSupportedCitiesArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getSupportedCitiesHandler,
};
