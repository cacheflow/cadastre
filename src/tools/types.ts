import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";

export type ToolHandler = (args: unknown) => Promise<CallToolResult>;

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  annotations?: ToolAnnotations;
  handler: ToolHandler;
}

/**
 * Every tool here is a read-only lookup against external public-record sources,
 * so clients can skip confirmation prompts. `openWorldHint` flags external data.
 */
export const READ_ONLY_LOOKUP: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: true,
};
