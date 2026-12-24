// The MCP tools, generated from core's registry: named with `_` for `.` (MCP tool names are `[A-Za-z0-9_-]`),
// with core's description, inputSchema (outputSchema is omitted from tools/list to keep agent context lean),
// and annotations from the tags. Defaults to core's curated tool set; `tools("readonly")` exposes only its
// read-only subset, and `tools("all")` exposes every public command.
import type { AnyCommand } from "@jsnb/core";
import { commandJsonSchema, coreToolCommands, publicCommands } from "@jsnb/core";
import type { Tool, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";

/** Which tool set `tools/list` advertises: curated core (default), read-only core subset, or all public commands. */
export type ToolSet = "core" | "readonly" | "all";

/** `cell.run` → `cell_run`. */
export const toolName = (command: AnyCommand): string => command.name.replace(".", "_");

function inToolSet(command: AnyCommand, set: ToolSet): boolean {
  if (set === "all") return true;
  if (!coreToolCommands.has(command.name)) return false;
  if (set === "readonly") return !command.tags.mutating && !command.tags.destructive;
  return true;
}

/**
 * The hints: read-only only for a command neither mutating nor destructive, destructive from its tag or a confirm
 * input, idempotent from its tag.
 */
function annotationsOf(command: AnyCommand): ToolAnnotations {
  const { tags } = command;
  return {
    readOnlyHint: !tags.mutating && !tags.destructive,
    destructiveHint: tags.destructive || "confirm" in command.input.shape,
    idempotentHint: tags.idempotent,
  };
}

/** One command as its tool; omits outputSchema so tools/list stays compact for LLM context windows. */
function toolOf(command: AnyCommand): Tool {
  const schema = commandJsonSchema(command);
  // every tool list is context an agent pays for: the dialect is the one MCP assumes when a schema names none
  const inputSchema = Object.fromEntries(
    Object.entries(schema.inputSchema).filter(([key]) => key !== "$schema"),
  );
  return {
    name: toolName(command),
    description: schema.description,
    inputSchema: ToolSchema.shape.inputSchema.parse(inputSchema),
    annotations: annotationsOf(command),
  };
}

const cache: Partial<Record<ToolSet, readonly Tool[]>> = {};

/** Tools in registry order, built once per set: curated core set by default, read-only core subset, or all public commands. */
export const tools = (set: ToolSet = "core"): readonly Tool[] =>
  (cache[set] ??= publicCommands()
    .filter((command) => inToolSet(command, set))
    .map(toolOf));

const byName = new Map(publicCommands().map((command) => [toolName(command), command]));

/** The command a tool name stands for within `set`; undefined for internal, unknown, or out-of-set names. */
export const commandOfTool = (name: string, set: ToolSet = "core"): AnyCommand | undefined => {
  const command = byName.get(name);
  if (command === undefined) return undefined;
  return inToolSet(command, set) ? command : undefined;
};
