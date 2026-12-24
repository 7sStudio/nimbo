// Built-in HTTP agent driver (OpenAI-compatible / Ollama / corporate gateways & Anthropic Messages API)
// executing Nimbo's curated commands in-process through the daemon dispatcher.
import { commandJsonSchema, coreToolCommands, publicCommands } from "@jsnb/core";
import type { AgentAccess, AgentMode, AnyCommand, Settings } from "@jsnb/core";

import type { Dispatch } from "../commands/dispatch.js";
import type { DriverCallbacks } from "./cliDriver.js";
import { mcpToolMode } from "./cliDriver.js";
import { extractCellId, summarizeToolCall } from "./steps.js";

const toolName = (name: string): string => name.replace(".", "_");

/** The commands a turn gets as tools: the same ones the MCP server would give it. */
export function commandsForMode(
  access: AgentAccess,
  mode: AgentMode = "agent",
): readonly AnyCommand[] {
  const all = publicCommands();
  const tools = mcpToolMode(access, mode);
  if (tools === "all") return all;
  const core = all.filter((c) => coreToolCommands.has(c.name));
  return tools === "core" ? core : core.filter((c) => !c.tags.mutating && !c.tags.destructive);
}

const prop = (obj: object, key: string): unknown => Reflect.get(obj, key);
const asObj = (value: unknown): object | null =>
  value !== null && typeof value === "object" ? value : null;
const asStr = (obj: object | null, key: string): string | undefined => {
  if (obj === null) return undefined;
  const v = prop(obj, key);
  return typeof v === "string" ? v : undefined;
};

const maxToolRounds = 60;
const maxOutputTokens = 8192;
const stoppedEarly = `The agent stopped after ${String(maxToolRounds)} rounds of tools. Send "continue" to go on.`;
const maxResultChars = 32_000;
const maxRetainedMessages = 60;
const maxRetainedChars = 400_000;

function trimResult(value: unknown): string {
  const raw = JSON.stringify(value);
  if (raw.length <= maxResultChars) return raw;
  return `${raw.slice(0, maxResultChars)}... [truncated; use cell_outputValue or cell_outputQuery]`;
}

function messageSize(msg: unknown): number {
  try {
    return JSON.stringify(msg).length;
  } catch {
    return 0;
  }
}

function isTurnBoundary(msg: unknown, format: "openai" | "anthropic"): boolean {
  const obj = asObj(msg);
  if (obj === null || asStr(obj, "role") !== "user") return false;
  if (format === "anthropic") return typeof prop(obj, "content") === "string";
  return true;
}

/** Caps retained conversation history at whole user-turn boundaries so tool calls and results remain balanced. */
function capMessages(messages: readonly unknown[], format: "openai" | "anthropic"): unknown[] {
  const hasLeadingSystem = format === "openai" && asStr(asObj(messages[0]), "role") === "system";
  const prefix = hasLeadingSystem ? [messages[0]] : [];
  const rest = hasLeadingSystem ? messages.slice(1) : [...messages];
  const starts: number[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (isTurnBoundary(rest[i], format)) starts.push(i);
  }
  const sizes = rest.map(messageSize);
  let totalChars = sizes.reduce((acc, n) => acc + n, 0);
  let startIdx = 0;
  const maxRest = Math.max(2, maxRetainedMessages - prefix.length);
  for (const candidate of starts) {
    if (rest.length - startIdx <= maxRest && totalChars <= maxRetainedChars) break;
    if (candidate <= startIdx) continue;
    for (let j = startIdx; j < candidate; j += 1) totalChars -= sizes[j] ?? 0;
    startIdx = candidate;
  }
  return [...prefix, ...rest.slice(startIdx)];
}

export type HttpConversation = {
  readonly messages: unknown[];
};

export type HttpRunInput = {
  readonly settings: Settings;
  readonly model?: string | null;
  readonly access?: AgentAccess;
  readonly mode?: AgentMode;
  readonly systemPrompt: string;
  readonly turnPrompt: string;
  readonly dispatch: Dispatch;
  readonly conversation: HttpConversation;
  readonly signal: AbortSignal;
  readonly callbacks: DriverCallbacks;
  readonly fetchImpl?: typeof fetch;
};

async function runToolCall(
  byTool: ReadonlyMap<string, AnyCommand>,
  dispatch: Dispatch,
  model: string,
  id: string,
  name: string,
  rawArgs: unknown,
  callbacks: DriverCallbacks,
): Promise<{ readonly ok: boolean; readonly content: string }> {
  const command = byTool.get(name);
  const cell = extractCellId(rawArgs);
  if (cell !== undefined) callbacks.onActiveCell(cell);
  callbacks.onStepStart({
    id,
    tool: name,
    summary: summarizeToolCall(name, rawArgs),
    ...(cell === undefined ? {} : { cell }),
    status: "running",
  });
  if (command === undefined) {
    callbacks.onStepDone(id, "error", `Unknown tool ${name}`);
    callbacks.onActiveCell(null);
    return { ok: false, content: JSON.stringify({ error: `Unknown tool: ${name}` }) };
  }
  const answer = await dispatch(command.name, rawArgs, {
    declaration: { client: "mcp", agent: model },
    peer: undefined,
    afterAnswer: () => undefined,
  });
  callbacks.onStepDone(
    id,
    answer.ok ? "ok" : "error",
    answer.ok ? undefined : answer.error.message,
  );
  callbacks.onActiveCell(null);
  return {
    ok: answer.ok,
    content: trimResult(answer.ok ? answer.result : { error: answer.error }),
  };
}

function parseArgsJson(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function runOpenAiLoop(
  input: HttpRunInput,
  baseUrl: string,
  apiKey: string | undefined,
): Promise<void> {
  const model =
    (input.model !== undefined && input.model !== null && input.model.trim() !== ""
      ? input.model.trim()
      : undefined) ??
    input.settings["agent.model"] ??
    input.settings["agent.http.model"];
  const cmds = commandsForMode(input.access ?? "notebook", input.mode ?? "agent");
  const byTool = new Map(cmds.map((c) => [toolName(c.name), c]));
  const tools = cmds.map((c) => {
    const schema = commandJsonSchema(c);
    return {
      type: "function",
      function: {
        name: toolName(c.name),
        description: schema.description,
        parameters: schema.inputSchema,
      },
    };
  });

  // Work on a staged copy so cancels/errors never leave dangling tool_calls in input.conversation.messages.
  const staged = [...input.conversation.messages];
  if (staged.length === 0) {
    staged.push({ role: "system", content: input.systemPrompt });
  } else {
    staged[0] = { role: "system", content: input.systemPrompt };
  }
  staged.push({ role: "user", content: input.turnPrompt });

  const commit = (): void => {
    const capped = capMessages(staged, "openai");
    input.conversation.messages.splice(0, input.conversation.messages.length, ...capped);
  };

  const endpoint = `${baseUrl.replace(/\/+$/u, "")}/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey !== undefined && apiKey !== "") headers.authorization = `Bearer ${apiKey}`;

  const fetchFn = input.fetchImpl ?? fetch;
  for (let round = 0; round < maxToolRounds; round++) {
    const resp = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, messages: staged, tools }),
      signal: input.signal,
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`HTTP ${String(resp.status)} from ${endpoint}: ${body.slice(0, 400)}`);
    }
    const payload: unknown = await resp.json();
    const choices = asObj(payload) !== null ? prop(asObj(payload) ?? {}, "choices") : undefined;
    const first = Array.isArray(choices) ? asObj(choices[0]) : null;
    const msg = first !== null ? asObj(prop(first, "message")) : null;
    if (msg === null) throw new Error("HTTP agent returned an empty response.");

    const content = asStr(msg, "content") ?? "";
    const toolCallsRaw = prop(msg, "tool_calls");
    const toolCalls = Array.isArray(toolCallsRaw) ? toolCallsRaw : [];
    staged.push(msg);

    if (content !== "") input.callbacks.onText(content, false);
    if (toolCalls.length === 0) {
      commit();
      return;
    }

    for (let i = 0; i < toolCalls.length; i++) {
      input.signal.throwIfAborted(); // a stop ends the batch, not only the next request
      const call = asObj(toolCalls[i]);
      if (call === null) continue;
      const fn = asObj(prop(call, "function"));
      const id = asStr(call, "id") ?? `tc_${String(round)}_${String(i)}`;
      const name = asStr(fn, "name") ?? "";
      const argsStr = asStr(fn, "arguments") ?? "{}";
      const result = await runToolCall(
        byTool,
        input.dispatch,
        model,
        id,
        name,
        parseArgsJson(argsStr),
        input.callbacks,
      );
      staged.push({ role: "tool", tool_call_id: id, content: result.content });
    }
  }
  commit();
  throw new Error(stoppedEarly);
}

async function runAnthropicLoop(
  input: HttpRunInput,
  baseUrl: string,
  apiKey: string | undefined,
): Promise<void> {
  const model =
    (input.model !== undefined && input.model !== null && input.model.trim() !== ""
      ? input.model.trim()
      : undefined) ??
    input.settings["agent.model"] ??
    input.settings["agent.http.model"];
  const cmds = commandsForMode(input.access ?? "notebook", input.mode ?? "agent");
  const byTool = new Map(cmds.map((c) => [toolName(c.name), c]));
  const tools = cmds.map((c) => {
    const schema = commandJsonSchema(c);
    return {
      name: toolName(c.name),
      description: schema.description,
      input_schema: schema.inputSchema,
    };
  });

  const staged = [...input.conversation.messages];
  staged.push({ role: "user", content: input.turnPrompt });

  const commit = (): void => {
    const capped = capMessages(staged, "anthropic");
    input.conversation.messages.splice(0, input.conversation.messages.length, ...capped);
  };

  const cleanBase = baseUrl.replace(/\/+$/u, "");
  const endpoint = cleanBase.endsWith("/v1") ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (apiKey !== undefined && apiKey !== "") headers["x-api-key"] = apiKey;

  const fetchFn = input.fetchImpl ?? fetch;
  for (let round = 0; round < maxToolRounds; round++) {
    const resp = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: maxOutputTokens,
        system: input.systemPrompt,
        messages: staged,
        tools,
      }),
      signal: input.signal,
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(`HTTP ${String(resp.status)} from ${endpoint}: ${body.slice(0, 400)}`);
    }
    const payload: unknown = await resp.json();
    const contentRaw = asObj(payload) !== null ? prop(asObj(payload) ?? {}, "content") : undefined;
    const blocks = Array.isArray(contentRaw) ? contentRaw : [];
    staged.push({ role: "assistant", content: blocks });

    const textParts: string[] = [];
    const toolUses: { readonly id: string; readonly name: string; readonly input: unknown }[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = asObj(blocks[i]);
      if (block === null) continue;
      const type = asStr(block, "type");
      if (type === "text") {
        const text = asStr(block, "text");
        if (text !== undefined && text !== "") textParts.push(text);
      } else if (type === "tool_use") {
        toolUses.push({
          id: asStr(block, "id") ?? `tu_${String(round)}_${String(i)}`,
          name: asStr(block, "name") ?? "",
          input: prop(block, "input") ?? {},
        });
      }
    }
    if (textParts.length > 0) input.callbacks.onText(textParts.join("\n"), false);
    if (toolUses.length === 0) {
      commit();
      return;
    }
    // the last call was cut in the middle: run, it would write half a cell
    if (asStr(asObj(payload), "stop_reason") === "max_tokens")
      throw new Error("The model's answer was cut at its length limit. Ask for a smaller change.");

    const toolResults: unknown[] = [];
    for (const tu of toolUses) {
      input.signal.throwIfAborted();
      const result = await runToolCall(
        byTool,
        input.dispatch,
        model,
        tu.id,
        tu.name,
        tu.input,
        input.callbacks,
      );
      toolResults.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: result.content,
        ...(result.ok ? {} : { is_error: true }),
      });
    }
    staged.push({ role: "user", content: toolResults });
  }
  commit();
  throw new Error(stoppedEarly);
}

/** Runs one turn against a configured OpenAI-compatible or Anthropic HTTP endpoint. */
export async function runHttpAgent(input: HttpRunInput): Promise<void> {
  const baseUrl = input.settings["agent.http.baseUrl"];
  if (baseUrl === null || baseUrl === "") {
    throw new Error("No HTTP agent endpoint configured. Set agent.http.baseUrl in User Settings.");
  }
  const keyEnv = input.settings["agent.http.apiKeyEnv"].trim();
  const apiKey = keyEnv === "" ? undefined : process.env[keyEnv];
  if (input.settings["agent.http.format"] === "anthropic") {
    await runAnthropicLoop(input, baseUrl, apiKey);
  } else {
    await runOpenAiLoop(input, baseUrl, apiKey);
  }
}
