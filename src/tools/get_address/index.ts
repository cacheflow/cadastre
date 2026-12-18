import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  fetch311,
  fetchFloodRisk,
  fetchHealthInspections,
  fetchParcel,
  fetchPermits,
  fetchViolations,
  fetchWaterSystem,
  findCity,
  geocodeAddress,
} from "../../cities/registry.js";
import type { BuildingReport } from "../../types.js";
import { getSettled } from "../../utils/getSettled.js";
import { getCoverage } from "../../utils/getCoverage.js";
import { toToolResult } from "../../utils/toToolResult.js";
import { READ_ONLY_LOOKUP, type ToolDefinition } from "../types.js";

const GetAddressArgsSchema = z.object({
  address: z
    .string()
    .min(5)
    .describe('Full US street address, e.g. "350 5th Ave, New York, NY"'),
  lookbackMonths: z
    .number()
    .int()
    .min(1)
    .max(60)
    .default(12)
    .describe("Lookback window in months for 311 complaints (default 12)"),
});

export const getAddressHandler = async (
  args: unknown,
): Promise<CallToolResult> => {
  const { address, lookbackMonths } = GetAddressArgsSchema.parse(args);
  const resolved = await geocodeAddress(address);
  const city = findCity(resolved.city, resolved.state, resolved.countyFips);

  const [
    floodRes,
    waterRes,
    parcelRes,
    vioRes,
    req311Res,
    permitRes,
    healthRes,
  ] = await Promise.allSettled([
    fetchFloodRisk(resolved),
    fetchWaterSystem(resolved),
    fetchParcel(resolved, city),
    fetchViolations(resolved, city, "all"),
    fetch311(resolved, city, lookbackMonths),
    fetchPermits(resolved, city),
    fetchHealthInspections(resolved, city),
  ]);

  const parcel = getSettled(parcelRes, "parcels");
  const violations = getSettled(vioRes, "violations");
  const serviceRequests311 = getSettled(req311Res, "311");
  const permits = getSettled(permitRes, "permits");
  const healthInspections = getSettled(healthRes, "health_inspections");

  const sections = [
    parcel,
    violations,
    serviceRequests311,
    permits,
    healthInspections,
  ];
  const coverage: BuildingReport["coverage"] = getCoverage(sections);


  const mapFloodRisk = (floodRes: PromiseSettledResult<any>) => {
    if (floodRes.status === "fulfilled") {
      return floodRes.value;
    } 
    else {
      return {
        zone: "UNKNOWN",
        highRiskSfha: false,
        riskLevel: "error",
        summary:
          floodRes.reason instanceof Error
            ? `Failed to fetch FEMA flood risk: ${floodRes.reason.message}`
            : "Failed to fetch FEMA flood risk.",
        source: "FEMA NFHL",
      };
    }
  }
  
  const mapWaterSystem = (waterRes: PromiseSettledResult<any>) => {
    if (waterRes.status === "fulfilled") {
      return waterRes.value;
    } 
    else {
      return {
        status: "error",
        healthBasedViolationCount: 0,
        openHealthBasedViolationCount: 0,
        recentHealthBasedViolations: [],
        summary:
          waterRes.reason instanceof Error
            ? `Failed to fetch EPA water system: ${waterRes.reason.message}`
            : "Failed to fetch EPA water system.",
        source: "EPA Envirofacts SDWIS",
      };
    }
  }

  const report: BuildingReport = {
    address: resolved,
    coverage,
    floodRisk: mapFloodRisk(floodRes),
    waterSystem: mapWaterSystem(waterRes),
    parcel,
    violations,
    serviceRequests311,
    permits,
    healthInspections,
  };

  return toToolResult(report as unknown as Record<string, unknown>);
};

export const getAddress: ToolDefinition = {
  name: "get_address",
  title: "Get civic report for an address",
  description:
    "Fetches a unified civic report for a US street address: FEMA flood zone plus municipal 311 complaints, code violations, building permits, and ground-floor health inspections when the city is supported.",
  schema: GetAddressArgsSchema,
  annotations: READ_ONLY_LOOKUP,
  handler: getAddressHandler,
};
