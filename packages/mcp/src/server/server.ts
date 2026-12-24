// The MCP server: tools/list from the registry, tools/call through the daemon, the two resources and their
// templates, as request handlers on the SDK's underlying server (the SDK's way for handlers of one's own: McpServer
// would make each tool's JSON Schema from Zod itself, and the registry contract wants core's); the agent's name is the MCP client's
// `clientInfo.name` from its `initialize` (claude-code, …), declared on every call so the cells it touches carry it in
// `meta.lastEdit`.
import { productName } from "@jsnb/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { rpcError } from "../errors/json.js";
import { defaultResultLimit } from "../errors/size.js";
import type { RequestContext, World } from "../io/world.js";
import { listResources, readResource, resourceTemplates } from "../resources/resources.js";
import { callTool } from "../tools/call.js";
import type { ToolSet } from "../tools/tools.js";
import { tools } from "../tools/tools.js";
import { listingDescription, listingTitle, listingWebsite } from "./listing.js";

/** How much of the agent's name the daemon keeps (its declaration's limit). */
const agentLength = 200;

/**
 * The agent's name as an HTTP header carries it: printable ASCII only (a header value cannot hold the rest, and a
 * control character could split it), trimmed, at most what the daemon keeps; none when nothing is left.
 */
function agentName(name: string | undefined): string | undefined {
  const kept = name
    ?.replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, agentLength);
  return kept === undefined || kept === "" ? undefined : kept;
}

/** What the server tells the agent once, in its `initialize` answer. */
const instructions =
  "nimbo notebook tools (cell.run is cell_run). Paths are relative to the workspace root (nearest ancestor with .nimbo/); " +
  "mutating tools start the daemon and open the notebook automatically. Server cells run in Node 24+ with built-in sql`...` / " +
  "sql.from(table, rows) / sql.load(table, csvOrJsonPath) (node:sqlite) and display.table/chart/http/mermaid/html/json; " +
  "export functions/values from server cells to expose them as typed RPCs/constants in client cells. Client cells run in the " +
  "browser with TSX/JSX auto-mount (return a JSX or DOM element directly, or display.react/div/chart/mermaid) and reactive " +
  "display.slider/select/input/checkbox controls that automatically re-run downstream cells. Check packages_list before " +
  "packages_add and secrets_list (names only) before using process.env secrets (never ask users to paste keys in chat). " +
  "Debug loop: call notebook_diagnostics for TypeScript errors, notebook_run or cell_run to execute, then notebook_errors " +
  "and cell_outputs (full stack traces & logs) or cell_snapshot (rendered client DOM) to fix every error until green. " +
  "When updating an existing cell, prefer cell_patch for surgical edits (or cell_update for full rewrites) passing textHash as base; reuse an existing empty cell instead of " +
  "leaving blank cells behind. Use notebook_search to find code across cells and kernel_scope to inspect live bindings. " +
  "To get back a deleted cell or an earlier version, use history_list and history_restore instead of rewriting it.";

/** Rejects with the JSON-RPC error for a request that is no tool call. */
const answering = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw rpcError(error);
  }
};

/** The server's settings: result frame cap (128 KiB default) and tool set ("core" default, "readonly", or "all"). */
export type McpOptions = { readonly resultLimit?: number; readonly tools?: ToolSet };

/** The MCP server over `world`, not yet connected to a transport. */
export function createMcpServer(
  world: World,
  version: string,
  options: McpOptions = {},
): McpServer {
  const mcp = new McpServer(
    {
      name: productName,
      version,
      title: listingTitle,
      description: listingDescription,
      websiteUrl: listingWebsite,
    },
    { instructions },
  );
  const { server } = mcp;
  server.registerCapabilities({ tools: {}, resources: {} });
  const agent = (): string | undefined => agentName(server.getClientVersion()?.name);
  const resultLimit = options.resultLimit ?? defaultResultLimit;
  const toolSet = options.tools ?? "core";
  const context = ({ signal }: { readonly signal: AbortSignal }): RequestContext => ({
    world,
    agent,
    signal,
    resultLimit,
    tools: toolSet,
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...tools(toolSet)] }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) =>
    callTool(params.name, params.arguments, context(extra)),
  );
  server.setRequestHandler(ListResourcesRequestSchema, (_request, extra) =>
    answering(listResources(context(extra))),
  );
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [...resourceTemplates],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }, extra) =>
    answering(readResource(params.uri, context(extra))),
  );
  return mcp;
}
