// Drag-and-drop data files (.csv, .tsv, .json, .ndjson, .sqlite, .db) onto the notebook canvas:
// uploads via `workspace.uploadFile`, inserts a runnable starter server cell, and runs it.
import type { CellId } from "@jsnb/core";
import { ref } from "vue";

import type { NewToast } from "../store/toasts.js";

/** Maximum file size accepted for drop upload (25 MiB, matching the server limit). */
export const maxDropBytes = 25 * 1024 * 1024;

export type DataFileKind = "tabular" | "sqlite";

const tabularExtensions = new Set([".csv", ".tsv", ".json", ".ndjson"]);
const sqliteExtensions = new Set([".sqlite", ".db"]);

function extensionOf(name: string): string {
  const base = name.split(/[\\/]/u).at(-1) ?? "";
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

/** Classifies a file name into `"tabular"`, `"sqlite"`, or `null` when unsupported. */
export function fileKindOf(name: string): DataFileKind | null {
  const ext = extensionOf(name);
  if (tabularExtensions.has(ext)) return "tabular";
  if (sqliteExtensions.has(ext)) return "sqlite";
  return null;
}

/** True when `name` has a data-file extension supported by notebook drag-and-drop. */
export function isSupportedDataFile(name: string): boolean {
  return fileKindOf(name) !== null;
}

/** Converts a workspace path like `data/2026-sales-2.csv` into a safe SQL table identifier (`t_2026_sales_2`). */
export function tableNameFromPath(path: string): string {
  const base = path.split(/[\\/]/u).at(-1) ?? "data";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const cleaned = stem
    .toLowerCase()
    .replace(/[^a-z0-9_]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  if (cleaned === "") return "data";
  return /^\d/u.test(cleaned) ? `t_${cleaned}` : cleaned;
}

/** Generates the runnable server cell source for an uploaded workspace path, or `null` if unsupported. */
export function starterCellSource(path: string): string | null {
  const kind = fileKindOf(path);
  if (kind === null) return null;
  if (kind === "tabular") {
    const table = tableNameFromPath(path);
    return [
      `sql.load(${JSON.stringify(table)}, ${JSON.stringify(path)});`,
      `const rows = sql\`SELECT * FROM "${table}" LIMIT 50\`;`,
      "display.table(rows);",
    ].join("\n");
  }
  return [
    'import { DatabaseSync } from "node:sqlite";',
    "",
    `const db = new DatabaseSync(${JSON.stringify(path)}, { readOnly: true });`,
    "try {",
    "  const tables = db",
    "    .prepare(\"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name\")",
    "    .all()",
    "    .map((row) => String(row.name));",
    '  console.log("Tables:", tables);',
    "  const firstTable = tables[0];",
    "  if (firstTable !== undefined) {",
    "    const quoted = firstTable.replaceAll('\"', '\"\"');",
    '    const rows = db.prepare(`SELECT * FROM "${quoted}" LIMIT 50`).all().map((row) => ({ ...row }));',
    "    display.table(rows);",
    "  }",
    "} finally {",
    "  db.close();",
    "}",
  ].join("\n");
}

/** Encodes raw bytes as base64 in fixed chunks so large files never exceed call-stack limits. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

function hasDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (types === undefined) return false;
  return Array.from(types).includes("Files");
}

export type FileDropDeps = {
  readonly off: () => boolean;
  readonly uploadFile: (input: {
    readonly name: string;
    readonly contentBase64: string;
  }) => Promise<{ readonly path: string; readonly bytes: number } | undefined>;
  readonly addServerCell: (source: string) => Promise<CellId | undefined>;
  readonly runCell: (cell: CellId) => Promise<unknown>;
  readonly selectCell: (cell: CellId) => void;
  readonly toast: (toast: NewToast) => void;
};

/** Manages dragover/drop overlay state and handles uploading dropped data files into runnable cells. */
export function useFileDrop(deps: FileDropDeps) {
  const dragging = ref(false);
  const uploading = ref(false);
  let depth = 0;

  function resetDrag(): void {
    depth = 0;
    dragging.value = false;
  }

  function onDragEnter(event: DragEvent): void {
    if (deps.off() || !hasDraggedFiles(event)) return;
    event.preventDefault();
    depth += 1;
    dragging.value = true;
  }

  function onDragOver(event: DragEvent): void {
    if (deps.off() || !hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    dragging.value = true;
  }

  function onDragLeave(event: DragEvent): void {
    if (!dragging.value) return;
    event.preventDefault();
    depth = Math.max(0, depth - 1);
    if (depth === 0) dragging.value = false;
  }

  async function handleFiles(files: readonly File[]): Promise<void> {
    if (deps.off() || files.length === 0) return;
    const supported = files.filter((file) => isSupportedDataFile(file.name));
    if (supported.length === 0) {
      deps.toast({
        kind: "info",
        title: "Unsupported file type",
        text: "Drop a .csv, .tsv, .json, .ndjson, .sqlite, or .db file to load it in a cell.",
      });
      return;
    }
    uploading.value = true;
    try {
      for (const file of supported) {
        if (file.size > maxDropBytes) {
          deps.toast({
            kind: "error",
            title: `${file.name} is too large`,
            text: "Files must be 25 MB or smaller to drop into the workspace.",
          });
          continue;
        }
        const contentBase64 = await fileToBase64(file);
        const uploaded = await deps.uploadFile({ name: file.name, contentBase64 });
        if (uploaded === undefined) continue;
        const source = starterCellSource(uploaded.path);
        if (source === null) continue;
        const cellId = await deps.addServerCell(source);
        if (cellId === undefined) continue;
        deps.selectCell(cellId);
        await deps.runCell(cellId);
      }
    } finally {
      uploading.value = false;
    }
  }

  function onDrop(event: DragEvent): void {
    const hadFiles = dragging.value || hasDraggedFiles(event);
    resetDrag();
    if (deps.off() || !hadFiles) return;
    event.preventDefault();
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    void handleFiles(dropped);
  }

  return {
    dragging,
    uploading,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
    handleFiles,
  };
}
