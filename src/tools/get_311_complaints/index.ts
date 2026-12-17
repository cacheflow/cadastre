import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { fetch311, findCity, geocodeAddress } from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const Get311ComplaintsArgsSchema = z.object({
  address: z.string().min(5).describe("Full US street address"),
  lookbackMonths: z
    .number()
    .int()
    .min(1)
    .max(60)
    .default(12)
    .describe("Lookback window in months for 311 complaints (default 12)"),
});

export const get311ComplaintsHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address, lookbackMonths } = Get311ComplaintsArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);
  const result = await fetch311(resolved, city, lookbackMonths);
  return toToolResult({ address: resolved, serviceRequests311: result });
};

export const get311Complaints: ToolDefinition = {
  name: "get_311_complaints",
  title: "Get 311 complaints related to an address",
  description:
    "Look up recent municipal 311 service requests for a street address.",
  schema: Get311ComplaintsArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: get311ComplaintsHandler,
};
