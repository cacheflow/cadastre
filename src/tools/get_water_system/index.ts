import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { fetchWaterSystem, geocodeAddress } from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetWaterSystemArgsSchema = z.object({
  address: z
    .string()
    .min(5)
    .describe('Full US street address, e.g. "400 High St, Jackson, MS 39201"'),
});

export const getWaterSystemHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address } = GetWaterSystemArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const waterSystem = await fetchWaterSystem(resolved);
  return toToolResult({ address: resolved, waterSystem });
};

export const getWaterSystem: ToolDefinition = {
  name: "get_water_system",
  title: "Get EPA drinking water compliance for an address",
  description:
    "Look up the primary active Community Water System serving a US address and its health-based Safe Drinking Water Act violations via EPA Envirofacts SDWIS.",
  schema: GetWaterSystemArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getWaterSystemHandler,
};
