import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  fetchParcel,
  findCity,
  geocodeAddress,
} from "../../cities/registry.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetParcelArgsSchema = z.object({
  address: z
    .string()
    .min(5)
    .describe('Full US street address, e.g. "400 High St, Jackson, MS 39201"'),
});

export const getParcelHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address } = GetParcelArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);
  const parcel = await fetchParcel(resolved, city);
  return toToolResult({ address: resolved, parcel });
};

export const getParcel: ToolDefinition = {
  name: "get_parcel",
  title: "Get parcel and ownership data for an address",
  description:
    "Look up parcel boundary match, parcel ID, owner, land use, acreage, and assessed values from Supabase PostGIS for supported cities (e.g., Jackson / Hinds County, MS).",
  schema: GetParcelArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getParcelHandler,
};
