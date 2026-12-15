// The MCP tools, generated from core's registry: named with `_` for `.` (MCP tool names are `[A-Za-z0-9_-]`),
// with core's description, inputSchema (outputSchema is omitted from tools/list to keep agent context lean),
// and annotations from the tags. Defaults to a curated 26-tool core set; `tools("all")` exposes every public command.
import type { AnyCommand } from "@jsnb/core";
import { commandJsonSchema, publicCommands } from "@jsnb/core";
import type { Tool, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";

/** Which tool set `tools/list` advertises: the curated 26-tool core set (default) or every public command. */
export type ToolSet = "core" | "all";

/** The curated core tools for coding agents: notebook/cell CRUD+run, outputs/query/snapshot, diagnostics, kernel, packages, secrets names. */
export const coreToolCommands: ReadonlySet<string> = new Set([
  "workspace.info",
  "notebook.create",
  "notebook.open",
  "notebook.get",
  "notebook.save",
  "notebook.run",
  "notebook.errors",
  "notebook.graph",
  "notebook.diagnostics",
  "notebook.bridge",
  "cell.add",
  "cell.get",
  "cell.update",
  "cell.move",
  "cell.delete",
  "cell.run",
  "cell.outputs",
  "cell.outputValue",
  "cell.outputQuery",
  "cell.snapshot",
  "kernel.status",
  "kernel.interrupt",
  "kernel.restart",
  "packages.list",
  "packages.add",
  "secrets.list",
]);

/** `cell.run` → `cell_run`. */
export const toolName = (command: AnyCommand): string => command.name.replace(".", "_");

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
  return {
    name: toolName(command),
    description: schema.description,
    inputSchema: ToolSchema.shape.inputSchema.parse(schema.inputSchema),
    annotations: annotationsOf(command),
  };
}

const cache: Partial<Record<ToolSet, readonly Tool[]>> = {};

/** Tools in registry order, built once per set: curated core set by default, or every public command with `"all"`. */
export const tools = (set: ToolSet = "core"): readonly Tool[] =>
  (cache[set] ??= publicCommands()
    .filter((command) => set === "all" || coreToolCommands.has(command.name))
    .map(toolOf));

const byName = new Map(publicCommands().map((command) => [toolName(command), command]));

/** The command a tool name stands for within `set`; undefined for internal, unknown, or out-of-set names. */
export const commandOfTool = (name: string, set: ToolSet = "core"): AnyCommand | undefined => {
  const command = byName.get(name);
  if (command === undefined) return undefined;
  return set === "all" || coreToolCommands.has(command.name) ? command : undefined;
};
