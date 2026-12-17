import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  fetchViolations,
  findCity,
  geocodeAddress,
} from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetViolationsArgsSchema = z.object({
  address: z.string().min(5).describe("Full US street address"),
  status: z
    .enum(["open", "all"])
    .default("open")
    .describe("Filter to only open violations or include closed ones"),
});

export const getViolationsHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address, status } = GetViolationsArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);
  const result = await fetchViolations(resolved, city, status);
  return toToolResult({ address: resolved, violations: result });
};

export const getViolations: ToolDefinition = {
  name: "get_violations",
  title: "Get building code violations for an address",
  description:
    "Look up municipal housing and building code violations for a street address.",
  schema: GetViolationsArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getViolationsHandler,
};
