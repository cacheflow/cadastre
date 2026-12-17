import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  fetchPermits,
  findCity,
  geocodeAddress,
} from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetPermitsArgsSchema = z.object({
  address: z.string().min(5).describe("Full US street address"),
});

export const getPermitsHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address } = GetPermitsArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);
  const result = await fetchPermits(resolved, city);
  return toToolResult({ address: resolved, permits: result });
};

export const getPermits: ToolDefinition = {
  name: "get_permits",
  title: "Get building permits related to an address",
  description:
    "Look up filed and issued construction/renovation permits for a street address.",
  schema: GetPermitsArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getPermitsHandler,
};
