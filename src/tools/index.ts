import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { get311Complaints } from "./get_311_complaints/index.js";
import { getAddress } from "./get_address/index.js";
import { getFloodRisk } from "./get_flood_risk/index.js";
import { getHealthInspections } from "./get_health_inspections/index.js";
import { getParcel } from "./get_parcel/index.js";
import { getPermits } from "./get_permits/index.js";
import { getSupportedCities } from "./get_supported_cities/index.js";
import { getViolations } from "./get_violations/index.js";
import { getWaterSystem } from "./get_water_system/index.js";
import type { ToolDefinition } from "./types.js";

export const BUILDING_TOOLS: ToolDefinition[] = [
  getSupportedCities,
  getAddress,
  getParcel,
  getFloodRisk,
  getWaterSystem,
  getViolations,
  get311Complaints,
  getPermits,
  getHealthInspections,
];

export function registerBuildingTools(server: McpServer): void {
  for (const tool of BUILDING_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.schema,
        annotations: tool.annotations,
      },
      (args) => tool.handler(args),
    );
  }
}
