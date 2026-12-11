#!/usr/bin/env node
// The `nimbo mcp` process: serveStdio over the real process, then exit with its code, so no keep-alive
// socket to the daemon holds an agent's shutdown. Pass `--tools=all` or `NIMBO_MCP_TOOLS=all` to expose all commands.
import { processWorld } from "./io/process.js";
import { serveStdio } from "./server/serve.js";

const all = process.argv.includes("--tools=all") || process.env.NIMBO_MCP_TOOLS === "all";
process.exit(await serveStdio(processWorld(), { tools: all ? "all" : "core" }));
