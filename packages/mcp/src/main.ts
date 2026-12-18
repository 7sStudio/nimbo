#!/usr/bin/env node
// The `nimbo mcp` process: serveStdio over the real process, then exit with its code, so no keep-alive
// socket to the daemon holds an agent's shutdown. Pass `--tools=readonly|all` / `--tools readonly|all`
// or `NIMBO_MCP_TOOLS=readonly|all` to narrow to read-only core tools or expose all public commands.
import { processWorld } from "./io/process.js";
import { serveStdio } from "./server/serve.js";

function parseToolMode(
  argv: readonly string[],
  envValue: string | undefined,
): "core" | "readonly" | "all" | null {
  let flagValue: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg.startsWith("--tools=")) {
      flagValue = arg.slice("--tools=".length);
    } else if (arg === "--tools") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) return null;
      flagValue = next;
      i += 1;
    } else {
      return null;
    }
  }
  const raw = flagValue ?? (envValue !== undefined && envValue !== "" ? envValue : "core");
  return raw === "core" || raw === "readonly" || raw === "all" ? raw : null;
}

const mode = parseToolMode(process.argv.slice(2), process.env.NIMBO_MCP_TOOLS);
if (mode === null) {
  process.stderr.write(
    "nimbo mcp: invalid arguments; expected --tools=core, --tools=readonly, or --tools=all (or --tools core|readonly|all).\n",
  );
  process.exit(2);
}

process.exit(await serveStdio(processWorld(), { tools: mode }));
