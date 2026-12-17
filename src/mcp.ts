import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerBuildingTools } from "./tools/index.js";

/**
 * Factory called once per HTTP request in stateless Streamable HTTP mode.
 * Each McpServer binds to a single transport instance, so creating a fresh
 * server per request isolates clients and prevents "already connected" errors.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "cadastre",
    version: "0.1.0",
  });

  registerBuildingTools(server);

  return server;
}
