import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  fetchHealthInspections,
  findCity,
  geocodeAddress,
} from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetHealthInspectionsArgsSchema = z.object({
  address: z.string().min(5).describe("Full US street address"),
});

export const getHealthInspectionsHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address } = GetHealthInspectionsArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);
  const result = await fetchHealthInspections(resolved, city);
  return toToolResult({ address: resolved, healthInspections: result });
};

export const getHealthInspections: ToolDefinition = {
  name: "get_health_inspections",
  title: "Get the health inspections related to an address",
  description:
    "Get detailed information about health inspections for a street address.",
  schema: GetHealthInspectionsArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getHealthInspectionsHandler,
};
