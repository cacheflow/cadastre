import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { fetchFloodRisk, geocodeAddress } from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetFloodRiskArgsSchema = z.object({
  address: z
    .string()
    .min(5)
    .describe('Full US street address, e.g. "400 High St, Jackson, MS 39201"'),
});

export const getFloodRiskHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address } = GetFloodRiskArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const floodRisk = await fetchFloodRisk(resolved);
  return toToolResult({ address: resolved, floodRisk });
};

export const getFloodRisk: ToolDefinition = {
  name: "get_flood_risk",
  title: "Get FEMA flood risk for an address",
  description:
    "Look up the FEMA National Flood Hazard Layer (NFHL) flood zone, Special Flood Hazard Area (SFHA) status, and base flood elevation for any US street address.",
  schema: GetFloodRiskArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getFloodRiskHandler,
};
