// Human-friendly step labels and cell-ID extraction for live agent tool calls.
import type { CellId } from "@jsnb/core";
import { CellId as CellIdSchema } from "@jsnb/core";

const prop = (obj: object, key: string): unknown => Reflect.get(obj, key);

export function normalizeToolName(raw: string): string {
  return raw.replace(/^(?:mcp__nimbo__|nimbo_)/u, "").replace(/\./gu, "_");
}

export function extractCellId(input: unknown): CellId | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const candidate = prop(input, "cell") ?? prop(input, "id");
  const parsed = CellIdSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export function summarizeToolCall(rawTool: string, input: unknown): string {
  const tool = normalizeToolName(rawTool);
  const obj = input !== null && typeof input === "object" ? input : null;
  const str = (key: string): string | undefined => {
    if (obj === null) return undefined;
    const v = prop(obj, key);
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  const strList = (key: string): readonly string[] => {
    if (obj === null) return [];
    const v = prop(obj, key);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  };

  switch (tool) {
    case "packages_add": {
      const names = strList("names");
      return names.length > 0 ? `Installing ${names.join(", ")}` : "Installing packages";
    }
    case "packages_list":
      return "Checking installed packages";
    case "secrets_list":
      return "Checking available secrets";
    case "cell_add": {
      const type = str("type");
      return type === undefined ? "Adding cell" : `Adding ${type} cell`;
    }
    case "cell_update": {
      const cell = str("cell");
      return cell === undefined ? "Updating cell" : `Updating ${cell}`;
    }
    case "cell_patch": {
      const cell = str("cell");
      return cell === undefined ? "Patching cell" : `Patching ${cell}`;
    }
    case "cell_delete": {
      const cell = str("cell");
      return cell === undefined ? "Removing cell" : `Removing ${cell}`;
    }
    case "cell_move":
      return "Reordering cell";
    case "cell_run": {
      const cell = str("cell");
      return cell === undefined ? "Running cell" : `Running ${cell}`;
    }
    case "cell_get":
    case "cell_outputs":
    case "cell_outputValue":
    case "cell_outputQuery":
      return "Inspecting cell output";
    case "cell_snapshot":
      return "Inspecting rendered client UI";
    case "notebook_run":
      return "Running notebook";
    case "notebook_diagnostics":
      return "Checking TypeScript diagnostics";
    case "notebook_errors":
      return "Inspecting runtime errors";
    case "notebook_get":
      return "Reading notebook";
    case "notebook_graph":
      return "Inspecting dependency graph";
    case "notebook_search": {
      const query = str("query");
      return query === undefined ? "Searching notebook" : `Searching for "${query.slice(0, 40)}"`;
    }
    case "history_list":
    case "history_diff":
      return "Looking through earlier versions";
    case "history_restore":
      return "Bringing back an earlier version";
    case "notebook_bridge":
      return "Inspecting server/client bridge";
    case "notebook_save":
      return "Saving notebook";
    case "kernel_scope":
      return "Inspecting kernel scope";
    case "kernel_restart":
      return "Restarting kernel";
    default:
      return tool.replace(/_/gu, " ");
  }
}
