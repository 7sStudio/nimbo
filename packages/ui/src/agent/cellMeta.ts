// Single source of truth for cell display metadata and editor selection formatting across the AI UI.
import type { AgentSelection, Cell, CellId, CellType } from "@jsnb/core";

const DEFAULT_FIRST_LINE_MAX = 60;
const MARKDOWN_HEADING_RE = /^#{1,6}(?:\s+|$)/u;

/** Selection fields accepted by selectionKey (compatible with both EditorSelection and AgentSelection). */
export type SelectionKeyInput = {
  readonly cell: CellId;
  readonly from?: number;
  readonly to?: number;
  readonly startLine: number;
  readonly endLine: number;
};

/** Resolved display metadata for a cell in mention menus, chips, selection pills, and turn cards. */
export type CellDisplayMeta = {
  readonly id: CellId;
  readonly index: number;
  readonly tag: string;
  readonly label: string;
  readonly title: string;
  readonly type: CellType;
  readonly lines: number;
  readonly hasError: boolean;
};

/** Formats a 1-based line range as "L14" for a single line or "L14–L28" for multiple lines. */
export function formatSelectionRange(sel: Pick<AgentSelection, "startLine" | "endLine">): string {
  const start = Math.min(sel.startLine, sel.endLine);
  const end = Math.max(sel.startLine, sel.endLine);
  return start === end ? `L${String(start)}` : `L${String(start)}–L${String(end)}`;
}

/** Stable key for deduplicating or dismissing an editor/agent selection. */
export function selectionKey(sel: SelectionKeyInput): string {
  if (sel.from !== undefined && sel.to !== undefined) {
    return `${sel.cell}:${String(sel.from)}:${String(sel.to)}`;
  }
  return `${sel.cell}:${String(sel.startLine)}:${String(sel.endLine)}`;
}

/** Trimmed first non-empty line of source (stripping leading markdown `#` heading markers), capped cleanly. */
export function cellFirstLine(source: string, maxLength = DEFAULT_FIRST_LINE_MAX): string {
  for (const raw of source.split("\n")) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const cleaned = trimmed.replace(MARKDOWN_HEADING_RE, "").trim();
    if (cleaned === "") continue;
    if (maxLength <= 0) return "";
    if (cleaned.length <= maxLength) return cleaned;
    return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return "";
}

/** Number of lines in a cell's source (an empty cell counts as 1 line). */
export function cellLineCount(source: string): number {
  return source === "" ? 1 : source.split("\n").length;
}

/** True when a cell failed execution or currently has editor diagnostics. */
export function cellHasError(cell: Pick<Cell, "status">, diagnosticCount?: number): boolean {
  return cell.status === "error" || (diagnosticCount ?? 0) > 0;
}

/** Computes consistent display metadata for a cell given its 1-based notebook index. */
export function cellDisplayMeta(
  cell: Pick<Cell, "id" | "type" | "source" | "status"> & { readonly meta?: Cell["meta"] },
  index1Based: number,
  resolvedName?: string,
  diagnosticCount?: number,
): CellDisplayMeta {
  const indexText = String(index1Based);
  const title =
    (resolvedName ?? "").trim() || (cell.meta?.title ?? "").trim() || cellFirstLine(cell.source);
  return {
    id: cell.id,
    index: index1Based,
    tag: `@cell-${indexText}`,
    label: `Cell ${indexText}`,
    title,
    type: cell.type,
    lines: cellLineCount(cell.source),
    hasError: cellHasError(cell, diagnosticCount),
  };
}
