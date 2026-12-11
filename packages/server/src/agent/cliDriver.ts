// Local authenticated CLI agent driver (Claude Code, Codex, Gemini CLI, OpenCode) wired to Nimbo's MCP server.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentProviderId, AgentScope, AgentStep, CellId } from "@jsnb/core";

import { extractCellId, normalizeToolName, summarizeToolCall } from "./steps.js";

export type DriverCallbacks = {
  readonly onSessionId: (id: string) => void;
  readonly onStepStart: (step: AgentStep) => void;
  readonly onStepDone: (id: string, status: "ok" | "error", detail?: string) => void;
  readonly onText: (text: string, append: boolean) => void;
  readonly onActiveCell: (cell: CellId | null) => void;
};

export type CliRunInput = {
  readonly provider: Exclude<AgentProviderId, "http">;
  readonly binary: string;
  readonly workspaceRoot: string;
  readonly notebookPath: string;
  readonly systemPrompt: string;
  readonly turnPrompt: string;
  readonly scope: AgentScope;
  readonly sessionId: string | null;
  readonly signal: AbortSignal;
  readonly callbacks: DriverCallbacks;
};

type McpCommand = { readonly command: string; readonly args: readonly string[] };

/** Resolves the MCP stdio command: sibling built @jsnb/mcp (monorepo or bundled npm tarball), else `nimbo mcp`. */
function resolveMcpCommand(): McpCommand {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../../mcp/dist/main.js"),
    resolve(here, "../../../../mcp/dist/main.js"),
    resolve(here, "../../../../@jsnb/mcp/dist/main.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: process.execPath, args: [candidate] };
    }
  }
  return { command: "nimbo", args: ["mcp"] };
}

const prop = (obj: object, key: string): unknown => Reflect.get(obj, key);

function asObj(value: unknown): object | null {
  return value !== null && typeof value === "object" ? value : null;
}

function asStr(obj: object | null, key: string): string | undefined {
  if (obj === null) return undefined;
  const v = prop(obj, key);
  return typeof v === "string" ? v : undefined;
}

/** Parses one NDJSON line from Claude Code (`--output-format stream-json --verbose`). */
function handleClaudeLine(line: string, callbacks: DriverCallbacks, stepSeq: { n: number }): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  const obj = asObj(parsed);
  if (obj === null) return;

  const sessionId = asStr(obj, "session_id");
  if (sessionId !== undefined && sessionId !== "") callbacks.onSessionId(sessionId);

  const type = asStr(obj, "type");
  if (type === "assistant") {
    const message = asObj(prop(obj, "message"));
    const content = message !== null ? prop(message, "content") : undefined;
    if (!Array.isArray(content)) return;
    const textParts: string[] = [];
    for (const item of content) {
      const block = asObj(item);
      if (block === null) continue;
      const kind = asStr(block, "type");
      if (kind === "text") {
        const text = asStr(block, "text");
        if (text !== undefined && text !== "") textParts.push(text);
      } else if (kind === "tool_use") {
        const id = asStr(block, "id") ?? `s_${String(++stepSeq.n)}`;
        const name = asStr(block, "name") ?? "tool";
        const input = prop(block, "input");
        const cell = extractCellId(input);
        if (cell !== undefined) callbacks.onActiveCell(cell);
        callbacks.onStepStart({
          id,
          tool: normalizeToolName(name),
          summary: summarizeToolCall(name, input),
          ...(cell === undefined ? {} : { cell }),
          status: "running",
        });
      }
    }
    if (textParts.length > 0) callbacks.onText(textParts.join("\n"), false);
    return;
  }

  if (type === "user") {
    const message = asObj(prop(obj, "message"));
    const content = message !== null ? prop(message, "content") : undefined;
    if (!Array.isArray(content)) return;
    for (const item of content) {
      const block = asObj(item);
      if (block === null || asStr(block, "type") !== "tool_result") continue;
      const id = asStr(block, "tool_use_id");
      const isError = prop(block, "is_error") === true;
      if (id !== undefined) callbacks.onStepDone(id, isError ? "error" : "ok");
    }
    callbacks.onActiveCell(null);
    return;
  }

  if (type === "result") {
    const result = asStr(obj, "result");
    if (result !== undefined && result !== "") callbacks.onText(result, false);
    callbacks.onActiveCell(null);
  }
}

/** Parses generic JSONL lines emitted by Codex, Gemini CLI, or OpenCode. */
function handleGenericJsonLine(
  line: string,
  callbacks: DriverCallbacks,
  stepSeq: { n: number },
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    if (line.trim() !== "") callbacks.onText(`${line}\n`, true);
    return;
  }
  const obj = asObj(parsed);
  if (obj === null) return;
  const sessionId = asStr(obj, "session_id") ?? asStr(obj, "sessionId") ?? asStr(obj, "thread_id");
  if (sessionId !== undefined && sessionId !== "") callbacks.onSessionId(sessionId);

  const type = asStr(obj, "type") ?? "";
  if (type.includes("tool") || type === "item.started") {
    const item = asObj(prop(obj, "item")) ?? obj;
    const name = asStr(item, "name") ?? asStr(item, "tool") ?? asStr(item, "type");
    if (name !== undefined && name !== "" && name !== "agent_message") {
      const id = asStr(item, "id") ?? `s_${String(++stepSeq.n)}`;
      const input = prop(item, "arguments") ?? prop(item, "input");
      const cell = extractCellId(input);
      if (cell !== undefined) callbacks.onActiveCell(cell);
      callbacks.onStepStart({
        id,
        tool: normalizeToolName(name),
        summary: summarizeToolCall(name, input),
        ...(cell === undefined ? {} : { cell }),
        status: type.includes("completed") || type.includes("result") ? "ok" : "running",
      });
      return;
    }
  }
  const text =
    asStr(obj, "text") ??
    asStr(obj, "delta") ??
    asStr(obj, "result") ??
    asStr(asObj(prop(obj, "item")), "text");
  if (text !== undefined && text !== "") {
    callbacks.onText(text, type.includes("delta"));
  }
}

/** Runs a local authenticated CLI agent against this workspace's Nimbo MCP server. */
export async function runCliAgent(input: CliRunInput): Promise<void> {
  const mcp = resolveMcpCommand();
  const tempDir = await mkdtemp(join(tmpdir(), "nimbo-agent-"));
  const mcpConfigPath = join(tempDir, "mcp-config.json");
  const mcpEnv: Record<string, string> = {
    NIMBO_NOTEBOOK: input.notebookPath,
  };
  const mcpJson = {
    mcpServers: {
      nimbo: {
        command: mcp.command,
        args: [...mcp.args],
        env: mcpEnv,
      },
    },
  };
  await writeFile(mcpConfigPath, `${JSON.stringify(mcpJson, null, 2)}\n`, { mode: 0o600 });
  await chmod(mcpConfigPath, 0o600).catch(() => undefined);

  try {
    let args: string[];
    const combinedPrompt = `${input.systemPrompt}\n\n${input.turnPrompt}`;
    switch (input.provider) {
      case "claude": {
        args = [
          "-p",
          input.turnPrompt,
          "--output-format",
          "stream-json",
          "--verbose",
          "--mcp-config",
          mcpConfigPath,
          "--strict-mcp-config",
          "--append-system-prompt",
          input.systemPrompt,
        ];
        if (input.scope === "notebook") {
          args.push("--tools", "", "--allowedTools", "mcp__nimbo__*");
        } else {
          args.push("--permission-mode", "acceptEdits", "--allowedTools", "mcp__nimbo__*");
        }
        if (input.sessionId !== null && input.sessionId !== "") {
          args.push("--resume", input.sessionId);
        }
        break;
      }
      case "antigravity": {
        args = [
          "-p",
          combinedPrompt,
          "--output-format",
          "stream-json",
          "--mode",
          input.scope === "notebook" ? "auto" : "accept-edits",
        ];
        if (input.sessionId !== null && input.sessionId !== "") {
          args.push("--resume", input.sessionId);
        }
        break;
      }
      case "cursor": {
        args = ["-p", "--output-format", "stream-json", "--force", combinedPrompt];
        break;
      }
      case "codex": {
        const mcpArgsLiteral = JSON.stringify([...mcp.args]);
        args = [
          "exec",
          "--json",
          "-c",
          `mcp_servers.nimbo.command=${JSON.stringify(mcp.command)}`,
          "-c",
          `mcp_servers.nimbo.args=${mcpArgsLiteral}`,
          ...(input.scope === "notebook" ? ["--sandbox", "read-only"] : ["--full-auto"]),
          combinedPrompt,
        ];
        break;
      }
      case "gemini": {
        args = ["-p", combinedPrompt, "--output-format", "stream-json"];
        break;
      }
      case "grok": {
        args = ["-p", combinedPrompt];
        break;
      }
      case "opencode": {
        args = ["run", "--format", "json", combinedPrompt];
        break;
      }
    }

    await new Promise<void>((resolveRun, rejectRun) => {
      if (input.signal.aborted) {
        rejectRun(new Error("Cancelled"));
        return;
      }
      const child = spawn(input.binary, args, {
        cwd: input.workspaceRoot,
        env: { ...process.env, NIMBO_NOTEBOOK: input.notebookPath },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdoutBuf = "";
      let stderrBuf = "";
      const stepSeq = { n: 0 };
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const onAbort = (): void => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          child.kill("SIGKILL");
        }, 2000);
      };
      input.signal.addEventListener("abort", onAbort, { once: true });

      const cleanup = (): void => {
        input.signal.removeEventListener("abort", onAbort);
        if (killTimer !== undefined) clearTimeout(killTimer);
      };

      const dispatchLine = (line: string): void => {
        const trimmed = line.trim();
        if (trimmed === "") return;
        if (input.provider === "claude" || input.provider === "antigravity") {
          handleClaudeLine(trimmed, input.callbacks, stepSeq);
        } else {
          handleGenericJsonLine(trimmed, input.callbacks, stepSeq);
        }
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuf += chunk;
        let idx = stdoutBuf.indexOf("\n");
        while (idx !== -1) {
          dispatchLine(stdoutBuf.slice(0, idx));
          stdoutBuf = stdoutBuf.slice(idx + 1);
          idx = stdoutBuf.indexOf("\n");
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrBuf += chunk;
        if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192);
      });

      child.on("error", (err) => {
        cleanup();
        rejectRun(err);
      });

      child.on("close", (code, signal) => {
        cleanup();
        if (stdoutBuf.trim() !== "") dispatchLine(stdoutBuf);
        if (input.signal.aborted) {
          rejectRun(new Error("Cancelled"));
          return;
        }
        if (code !== 0) {
          const detail =
            stderrBuf.trim() || `exited with code ${String(code ?? signal ?? "unknown")}`;
          rejectRun(new Error(`${input.provider} failed: ${detail}`));
          return;
        }
        resolveRun();
      });
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
