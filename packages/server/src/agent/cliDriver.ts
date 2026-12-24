// Local authenticated CLI agent driver (Claude Code, Antigravity CLI, Cursor, Codex, Gemini CLI, Grok, OpenCode)
// wired to Nimbo's MCP server and/or live Nimbo CLI.
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentAccess, AgentMode, AgentProviderId, AgentStep, CellId } from "@jsnb/core";

import { extractCellId, normalizeToolName, summarizeToolCall } from "./steps.js";
import type { McpCommand } from "./mcpConfig.js";
import { resolveMcpCommand } from "./mcpConfig.js";

export type DriverCallbacks = {
  readonly onSessionId: (id: string) => void;
  readonly onStepStart: (step: AgentStep) => void;
  readonly onStepDone: (id: string, status: "ok" | "error", detail?: string) => void;
  readonly onText: (text: string, append: boolean) => void;
  readonly onActiveCell: (cell: CellId | null) => void;
};

export type McpToolMode = "core" | "readonly" | "all";

/** Ask and Plan change nothing, unless the user gave the agent full access. */
export const isReadOnly = (access: AgentAccess, mode: AgentMode): boolean =>
  mode !== "agent" && access !== "full";

/** The Nimbo tools a turn gets, held to by the MCP server itself. */
export function mcpToolMode(access: AgentAccess, mode: AgentMode): McpToolMode {
  if (access === "full") return "all";
  return mode === "agent" ? "core" : "readonly";
}

export type CliRunInput = {
  readonly provider: Exclude<AgentProviderId, "http">;
  readonly binary: string;
  readonly workspaceRoot: string;
  readonly notebookPath: string;
  readonly systemPrompt: string;
  readonly turnPrompt: string;
  readonly access: AgentAccess;
  readonly mode: AgentMode;
  readonly mcpConfigured?: boolean;
  /** Notebook access holds it to the notebook's tools (mcpConfig.ts isConfined). */
  readonly confined?: boolean;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly sessionId: string | null;
  readonly signal: AbortSignal;
  readonly callbacks: DriverCallbacks;
};

/** Resolves a shell-invocable `nimbo` CLI command for agents without per-invocation MCP config flags. */
export function resolveNimboCliCommand(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../../cli/dist/main.js"),
    resolve(here, "../../../../cli/dist/main.js"),
    resolve(here, "../../../../@jsnb/cli/dist/main.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return `${JSON.stringify(process.execPath)} ${JSON.stringify(candidate)}`;
    }
  }
  return "nimbo";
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

const STEP_ERROR_MAX = 140;
const BOILERPLATE_LINE = /^(?:Command exited with code \d+\.?|Command output:|Exit code \d+)$/iu;

function extractRawText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((item) => extractRawText(item))
      .filter((s) => s !== "")
      .join("\n");
  }
  const obj = asObj(raw);
  if (obj === null) return "";
  return asStr(obj, "text") ?? asStr(obj, "message") ?? asStr(obj, "error") ?? "";
}

/** Extracts a concise single-line failure detail (clipped to 140 chars) from tool error output. */
function extractStepErrorDetail(raw: unknown): string | undefined {
  const text = extractRawText(raw);
  if (text.trim() === "") return undefined;
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => line !== "");
  if (lines.length === 0) return undefined;
  const picked = lines.find((line) => !BOILERPLATE_LINE.test(line)) ?? lines[0];
  if (picked === undefined) return undefined;
  return picked.length > STEP_ERROR_MAX ? `${picked.slice(0, STEP_ERROR_MAX - 3)}...` : picked;
}

export type StreamOutcome = {
  error: string | null;
  hasOutput: boolean;
  hasSteps: boolean;
  startedSteps?: Set<string>;
};

/** Parses one NDJSON line from Claude Code (`--output-format stream-json --verbose`). */
export function handleClaudeLine(
  line: string,
  callbacks: DriverCallbacks,
  stepSeq: { n: number },
  outcome: StreamOutcome,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  const obj = asObj(parsed);
  if (obj === null) return;

  const sessionId = asStr(obj, "session_id");
  const isErrorResult = asStr(obj, "type") === "result" && prop(obj, "is_error") === true;
  if (!isErrorResult && sessionId !== undefined && sessionId !== "") {
    callbacks.onSessionId(sessionId);
  }

  const type = asStr(obj, "type");
  if (type === "assistant") {
    if (prop(obj, "is_api_error_message") === true) {
      const message = asObj(prop(obj, "message"));
      const content = message !== null ? prop(message, "content") : undefined;
      if (Array.isArray(content)) {
        const errText = content
          .map((item) => asStr(asObj(item), "text") ?? "")
          .filter((s) => s !== "")
          .join("\n");
        if (errText !== "") outcome.error = errText;
      }
      return;
    }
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
        outcome.hasSteps = true;
        callbacks.onStepStart({
          id,
          tool: normalizeToolName(name),
          summary: summarizeToolCall(name, input),
          ...(cell === undefined ? {} : { cell }),
          status: "running",
        });
      }
    }
    if (textParts.length > 0) {
      outcome.hasOutput = true;
      callbacks.onText(textParts.join("\n"), false);
    }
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
      const detail = isError ? extractStepErrorDetail(prop(block, "content")) : undefined;
      if (id !== undefined) callbacks.onStepDone(id, isError ? "error" : "ok", detail);
    }
    callbacks.onActiveCell(null);
    return;
  }

  if (type === "result") {
    const result = asStr(obj, "result");
    if (prop(obj, "is_error") === true) {
      outcome.error =
        result !== undefined && result !== ""
          ? result
          : (outcome.error ?? "Claude returned an error");
      callbacks.onActiveCell(null);
      return;
    }
    if (result !== undefined && result !== "") {
      outcome.hasOutput = true;
      callbacks.onText(result, false);
    }
    callbacks.onActiveCell(null);
  }
}

function summarizeAgyTool(toolName: string, params: unknown): string {
  const obj = asObj(params);
  if (toolName === "run_command") {
    const cmd = asStr(obj, "CommandLine") ?? "";
    const trimmed = cmd.replace(/\s+/gu, " ").trim();
    const isNimboCli = /\bnimbo\b|@jsnb\/cli|packages\/cli\/dist\/main\.js/u.test(trimmed);
    if (isNimboCli) {
      if (trimmed.includes("cell add")) return "Add notebook cell";
      if (trimmed.includes("cell patch")) return "Patch notebook cell";
      if (trimmed.includes("cell update")) return "Update notebook cell";
      if (trimmed.includes("cell delete")) return "Delete notebook cell";
      if (trimmed.includes("cell run") || trimmed.includes(" run ")) return "Run notebook cells";
      if (trimmed.includes("notebook search")) return "Search notebook cells";
      if (trimmed.includes("kernel scope")) return "Inspect kernel scope";
      if (trimmed.includes(" check")) return "Check TypeScript diagnostics";
      if (trimmed.includes(" errors")) return "Inspect runtime errors";
      if (trimmed.includes(" add ")) return "Install npm package";
    }
    return trimmed === "" ? "Run command" : `Run ${trimmed.slice(0, 64)}`;
  }
  return summarizeToolCall(toolName, params);
}

/** Parses one NDJSON line from Antigravity CLI (`agy --output-format stream-json`). */
export function handleAntigravityLine(
  line: string,
  callbacks: DriverCallbacks,
  stepSeq: { n: number },
  outcome: StreamOutcome,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  const obj = asObj(parsed);
  if (obj === null) return;

  const event = asStr(obj, "event");
  const topConvId = asStr(obj, "conversation_id");
  if (topConvId !== undefined && topConvId !== "") callbacks.onSessionId(topConvId);

  if (event === "step_update") {
    const update = asObj(prop(obj, "step_update"));
    if (update === null) return;
    const convId = asStr(update, "conversation_id");
    if (convId !== undefined && convId !== "") callbacks.onSessionId(convId);

    const stepType = asStr(update, "step_type");
    const state = asStr(update, "state");
    const stepIndex = prop(update, "step_index");
    const stepId =
      typeof stepIndex === "number" ? `agy_${String(stepIndex)}` : `agy_${String(++stepSeq.n)}`;

    if (stepType === "agent_response") {
      const delta = asStr(update, "text_delta");
      if (delta !== undefined && delta !== "") {
        outcome.hasOutput = true;
        callbacks.onText(delta, true);
      }
      return;
    }

    if (stepType === "tool") {
      const toolInfo = asObj(prop(update, "tool_info"));
      const rawName = asStr(update, "tool_name") ?? asStr(toolInfo, "name") ?? "tool";
      const params = toolInfo !== null ? prop(toolInfo, "parameters") : undefined;
      const cell = extractCellId(params);
      const started = (outcome.startedSteps ??= new Set());
      if (state === "ACTIVE") {
        if (cell !== undefined) callbacks.onActiveCell(cell);
        outcome.hasSteps = true;
        started.add(stepId);
        callbacks.onStepStart({
          id: stepId,
          tool: normalizeToolName(rawName),
          summary: summarizeAgyTool(rawName, params),
          ...(cell === undefined ? {} : { cell }),
          status: "running",
        });
      } else if (state === "DONE" || state === "ERROR") {
        const output = asStr(toolInfo, "output") ?? "";
        const toolError = asStr(toolInfo, "error");
        const failed =
          state === "ERROR" ||
          /Command exited with code [1-9]/u.test(output) ||
          toolError !== undefined;
        const detail = failed
          ? (extractStepErrorDetail(toolError) ?? extractStepErrorDetail(output))
          : undefined;
        outcome.hasSteps = true;
        if (started.has(stepId)) {
          callbacks.onStepDone(stepId, failed ? "error" : "ok", detail);
        } else {
          started.add(stepId);
          callbacks.onStepStart({
            id: stepId,
            tool: normalizeToolName(rawName),
            summary: summarizeAgyTool(rawName, params),
            ...(cell === undefined ? {} : { cell }),
            status: failed ? "error" : "ok",
            ...(detail === undefined ? {} : { detail }),
          });
        }
        callbacks.onActiveCell(null);
      }
      return;
    }
    return;
  }

  if (event === "result") {
    const res = asObj(prop(obj, "result"));
    if (res === null) return;
    const convId = asStr(res, "conversation_id");
    const status = asStr(res, "status");
    const errText = asStr(res, "error");
    const response = asStr(res, "response");

    if (status !== undefined && status !== "SUCCESS") {
      outcome.error = errText ?? response ?? `antigravity ended with status ${status}`;
      callbacks.onActiveCell(null);
      return;
    }
    if (convId !== undefined && convId !== "") callbacks.onSessionId(convId);
    if (response !== undefined && response !== "") {
      outcome.hasOutput = true;
      callbacks.onText(response, false);
    }
    callbacks.onActiveCell(null);
    return;
  }

  if (event === "error") {
    const msg =
      asStr(obj, "error") ??
      asStr(asObj(prop(obj, "error")), "message") ??
      asStr(obj, "message") ??
      "antigravity returned an error";
    outcome.error = msg;
    callbacks.onActiveCell(null);
  }
}

/** OpenCode's events carry a `part`: a whole message, or a tool call once it ended. */
function handleOpenCodePart(
  part: object,
  callbacks: DriverCallbacks,
  outcome: StreamOutcome,
): void {
  const type = asStr(part, "type");
  if (type === "text") {
    const text = asStr(part, "text") ?? "";
    if (text === "") return;
    outcome.hasOutput = true;
    callbacks.onText(text, false);
    return;
  }
  const name = asStr(part, "tool");
  if (type !== "tool" || name === undefined) return;
  const state = asObj(prop(part, "state"));
  const input = state === null ? undefined : prop(state, "input");
  const cell = extractCellId(input);
  if (cell !== undefined) callbacks.onActiveCell(cell);
  outcome.hasSteps = true;
  const id = asStr(part, "id") ?? asStr(part, "callID") ?? name;
  const failed = asStr(state, "status") === "error";
  callbacks.onStepStart({
    id,
    tool: normalizeToolName(name),
    summary: summarizeToolCall(name, input),
    ...(cell === undefined ? {} : { cell }),
    status: "running",
  });
  const detail = failed ? extractStepErrorDetail(prop(state ?? {}, "error")) : undefined;
  callbacks.onStepDone(id, failed ? "error" : "ok", detail);
}

/** Parses generic JSONL lines emitted by Codex, Cursor, Gemini CLI, Grok, or OpenCode. */
function handleGenericJsonLine(
  line: string,
  callbacks: DriverCallbacks,
  stepSeq: { n: number },
  outcome: StreamOutcome,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    if (line.trim() !== "") {
      outcome.hasOutput = true;
      callbacks.onText(`${line}\n`, true);
    }
    return;
  }
  const obj = asObj(parsed);
  if (obj === null) return;
  const sessionId =
    asStr(obj, "session_id") ??
    asStr(obj, "sessionId") ??
    asStr(obj, "thread_id") ??
    asStr(obj, "conversation_id");
  if (sessionId !== undefined && sessionId !== "") callbacks.onSessionId(sessionId);

  const type = asStr(obj, "type") ?? "";
  if (type === "error") {
    const msg =
      asStr(obj, "message") ??
      asStr(obj, "error") ??
      asStr(asObj(prop(obj, "error")), "message") ??
      asStr(asObj(prop(asObj(prop(obj, "error")) ?? {}, "data")), "message");
    if (msg !== undefined && msg !== "") outcome.error = msg;
    return;
  }
  const part = asObj(prop(obj, "part"));
  if (part !== null) {
    handleOpenCodePart(part, callbacks, outcome);
    return;
  }
  if (type.includes("tool") || type === "item.started") {
    const item = asObj(prop(obj, "item")) ?? obj;
    const name = asStr(item, "name") ?? asStr(item, "tool") ?? asStr(item, "type");
    if (name !== undefined && name !== "" && name !== "agent_message") {
      const id = asStr(item, "id") ?? `s_${String(++stepSeq.n)}`;
      const input = prop(item, "arguments") ?? prop(item, "input");
      const cell = extractCellId(input);
      if (cell !== undefined) callbacks.onActiveCell(cell);
      outcome.hasSteps = true;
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
    outcome.hasOutput = true;
    callbacks.onText(text, type.includes("delta"));
  }
}

type ArgsInput = Pick<
  CliRunInput,
  | "provider"
  | "systemPrompt"
  | "turnPrompt"
  | "access"
  | "mode"
  | "mcpConfigured"
  | "confined"
  | "model"
  | "effort"
  | "sessionId"
>;

/**
 * What each CLI is told it may do. A read-only turn runs in the CLI's own read-only mode; an agent without Nimbo's MCP
 * works through the `nimbo` command in its shell, so it has to be let run commands to do anything at all.
 */
function permissionArgs(input: ArgsInput): string[] {
  const { access, mode } = input;
  const full = access === "full";
  const readOnly = isReadOnly(access, mode);
  switch (input.provider) {
    case "claude":
      if (full) return ["--dangerously-skip-permissions"];
      if (access === "notebook") return ["--tools", "", "--allowedTools", "mcp__nimbo__*"];
      if (readOnly) return ["--tools", "Read,Grep,Glob", "--allowedTools", "mcp__nimbo__*"];
      return ["--permission-mode", "acceptEdits", "--allowedTools", "mcp__nimbo__*"];
    case "antigravity":
      if (readOnly) return ["--mode", "plan"];
      if (access === "notebook" && input.mcpConfigured === true) return ["--mode", "auto"];
      return ["--dangerously-skip-permissions"];
    case "cursor":
      if (readOnly) return ["--mode", mode === "plan" ? "plan" : "ask"];
      return ["--force"];
    case "codex":
      if (full) return ["--dangerously-bypass-approvals-and-sandbox"];
      return ["--sandbox", access === "workspace" && !readOnly ? "workspace-write" : "read-only"];
    case "gemini":
      return ["--approval-mode", readOnly ? "plan" : "yolo"];
    case "opencode": {
      // the config of its own server says what it may do (openCodeConfig)
      const own = input.confined === true ? ["--standalone"] : [];
      if (own.length > 0 && access === "notebook") return own;
      return [...own, ...(readOnly ? ["--agent", "plan"] : ["--auto"])];
    }
    case "grok":
      return readOnly ? ["--permission-mode", "plan"] : ["--always-approve"];
  }
}

/** What OpenCode's own server is given for a turn: nimbo's MCP server, and with notebook access nothing besides. */
function openCodeConfig(
  access: AgentAccess,
  mcp: McpCommand,
  environment: Readonly<Record<string, string>>,
): string {
  const rule = (action: string, effect: "allow" | "deny") => ({ action, resource: "*", effect });
  return JSON.stringify({
    permissions: [...(access === "notebook" ? [rule("*", "deny")] : []), rule("nimbo_*", "allow")],
    mcp: {
      servers: { nimbo: { type: "local", command: [mcp.command, ...mcp.args], environment } },
    },
  });
}

/** Where each CLI documents the flags a turn is started with. */
export const helpArgs: Readonly<Record<CliRunInput["provider"], readonly string[]>> = {
  claude: ["--help"],
  antigravity: ["--help"],
  cursor: ["--help"],
  codex: ["exec", "--help"],
  gemini: ["--help"],
  grok: ["--help"],
  opencode: ["run", "--help"],
};

/** Builds provider-specific CLI arguments, including optional `--model`, `--effort`, and `--resume`. */
export function buildCliArgs(input: ArgsInput, mcpConfigPath: string, mcp: McpCommand): string[] {
  const combinedPrompt = `${input.systemPrompt}\n\n${input.turnPrompt}`;
  const model = input.model?.trim() ?? "";
  const effort = input.effort?.trim() ?? "";
  const sessionId = input.sessionId ?? "";
  const permissions = permissionArgs(input);
  const modelArgs = model === "" ? [] : ["--model", model];
  const resumeArgs = sessionId === "" ? [] : ["--resume", sessionId];

  switch (input.provider) {
    case "claude":
      return [
        "-p",
        input.turnPrompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--mcp-config",
        mcpConfigPath,
        // full access is the user's own Claude Code, with the MCP servers they set up
        ...(input.access === "full" ? [] : ["--strict-mcp-config"]),
        "--append-system-prompt",
        input.systemPrompt,
        ...modelArgs,
        ...(effort === "" ? [] : ["--effort", effort]),
        ...permissions,
        ...resumeArgs,
      ];
    case "antigravity":
      return [
        "-p",
        combinedPrompt,
        "--output-format",
        "stream-json",
        ...permissions,
        ...modelArgs,
        ...resumeArgs,
      ];
    case "cursor":
      return ["-p", "--output-format", "stream-json", ...permissions, ...modelArgs, combinedPrompt];
    case "codex":
      return [
        "exec",
        "--json",
        // a notebook's folder need not be a git repository, which Codex otherwise refuses to run in
        "--skip-git-repo-check",
        "-c",
        `mcp_servers.nimbo.command=${JSON.stringify(mcp.command)}`,
        "-c",
        `mcp_servers.nimbo.args=${JSON.stringify([...mcp.args])}`,
        ...permissions,
        ...modelArgs,
        ...(effort === "" ? [] : ["--effort", effort]),
        combinedPrompt,
      ];
    case "gemini":
      return ["-p", combinedPrompt, "--output-format", "stream-json", ...permissions, ...modelArgs];
    case "grok":
      return ["-p", combinedPrompt, ...permissions, ...modelArgs];
    case "opencode": {
      const variant = model !== "" && effort !== "" ? `${model}#${effort}` : model;
      return [
        "run",
        "--format",
        "json",
        ...permissions,
        ...(variant === "" ? [] : ["--model", variant]),
        combinedPrompt,
      ];
    }
  }
}

function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Process group already exited; fall through to direct kill.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Child already gone.
  }
}

/** Runs a local authenticated CLI agent against this workspace's Nimbo daemon / MCP server. */
export async function runCliAgent(input: CliRunInput): Promise<void> {
  const toolMode = mcpToolMode(input.access, input.mode);
  const mcp = resolveMcpCommand(toolMode);
  const tempDir = await mkdtemp(join(tmpdir(), "nimbo-agent-"));
  const mcpConfigPath = join(tempDir, "mcp-config.json");
  const mcpEnv: Record<string, string> = {
    NIMBO_NOTEBOOK: input.notebookPath,
    NIMBO_AGENT: input.provider,
    NIMBO_MCP_TOOLS: toolMode,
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
    const args = buildCliArgs(input, mcpConfigPath, mcp);

    await new Promise<void>((resolveRun, rejectRun) => {
      if (input.signal.aborted) {
        rejectRun(new Error("Cancelled"));
        return;
      }
      const child = spawn(input.binary, args, {
        cwd: input.workspaceRoot,
        detached: process.platform !== "win32",
        env: {
          ...process.env,
          NIMBO_NOTEBOOK: input.notebookPath,
          NIMBO_AGENT: input.provider,
          NIMBO_MCP_TOOLS: toolMode,
          ...(input.provider === "opencode" && input.confined === true
            ? { OPENCODE_CONFIG_CONTENT: openCodeConfig(input.access, mcp, mcpEnv) }
            : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdoutBuf = "";
      let stderrBuf = "";
      const stepSeq = { n: 0 };
      const outcome: StreamOutcome = { error: null, hasOutput: false, hasSteps: false };
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const onAbort = (): void => {
        signalTree(child, "SIGTERM");
        killTimer = setTimeout(() => {
          signalTree(child, "SIGKILL");
        }, 2000);
        killTimer.unref();
      };
      input.signal.addEventListener("abort", onAbort, { once: true });

      const cleanup = (): void => {
        input.signal.removeEventListener("abort", onAbort);
        if (killTimer !== undefined) clearTimeout(killTimer);
        // Clean up any surviving grandchild processes (e.g. spawned `nimbo mcp`) in this process group.
        signalTree(child, "SIGTERM");
      };

      const dispatchLine = (line: string): void => {
        const trimmed = line.trim();
        if (trimmed === "") return;
        if (input.provider === "claude") {
          handleClaudeLine(trimmed, input.callbacks, stepSeq, outcome);
        } else if (input.provider === "antigravity") {
          handleAntigravityLine(trimmed, input.callbacks, stepSeq, outcome);
        } else {
          handleGenericJsonLine(trimmed, input.callbacks, stepSeq, outcome);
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

      child.once("error", (err) => {
        cleanup();
        rejectRun(new Error(`Failed to start ${input.provider}: ${err.message}`));
      });

      child.once("close", (code) => {
        cleanup();
        if (stdoutBuf.trim() !== "") dispatchLine(stdoutBuf);
        if (input.signal.aborted) {
          rejectRun(new Error("Cancelled"));
          return;
        }
        if (outcome.error !== null) {
          rejectRun(new Error(`${input.provider} failed: ${outcome.error}`));
          return;
        }
        if (code !== 0) {
          const detail = stderrBuf.trim().split(/\r?\n/u).slice(-4).join(" ").trim();
          rejectRun(
            new Error(
              detail !== ""
                ? `${input.provider} failed: ${detail}`
                : `${input.provider} exited with code ${String(code)}`,
            ),
          );
          return;
        }
        if (!outcome.hasOutput && !outcome.hasSteps) {
          const stderrHint = stderrBuf.trim().split(/\r?\n/u).slice(-2).join(" ").trim();
          input.callbacks.onText(
            stderrHint !== ""
              ? `${input.provider} finished with no response (${stderrHint}).`
              : `${input.provider} finished without returning any output or edits.`,
            false,
          );
        }
        resolveRun();
      });
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
