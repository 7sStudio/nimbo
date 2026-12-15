// CSV of a grid ("CSV for records"), RFC 4180 with CRLF lines and a header row; text cells that a
// spreadsheet would run as a formula start with an apostrophe.
import { leafText } from "./leaf.js";
import { toPlain } from "./plain.js";
import type { Cell, Grid } from "./records.js";
import { cellOf, gridOf } from "./records.js";
import { isContainer, isJsonObject, kindOf, refTarget, resolve, textField } from "./wire.js";

/** The JSON text of a plain value (toPlain's output), empty for undefined, which JSON cannot write. */
export const jsonText = (value: unknown): string =>
  value === undefined ? "" : JSON.stringify(value);

const needsQuotes = /[",\r\n]|^\s|\s$/;
const formula = /^[=+\-@\t\r]/;

/** One field: quoted when it holds a quote, a comma, a line break or edge spaces; formula-like text defused. */
function csvField(text: string, isText: boolean): string {
  const safe = isText && formula.test(text) ? `'${text}` : text;
  return needsQuotes.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A cell's CSV text: empty for absent, null and undefined; dates as ISO; containers as compact JSON. */
function cellText(cell: Cell, root: unknown): { readonly text: string; readonly isText: boolean } {
  if (!cell.present || cell.kind === "null" || cell.kind === "undefined")
    return { text: "", isText: false };
  if (typeof cell.node === "string") return { text: cell.node, isText: true };
  if (isContainer(cell.kind) || cell.kind === "ref")
    return { text: jsonText(toPlain(cell.node, root)), isText: true };
  const text =
    cell.kind === "date" ? (textField(cell.node, "iso") ?? "") : leafText(cell.node, cell.kind);
  return { text, isText: cell.kind === "error" || cell.kind === "function" };
}

/** The CSV of a grid: a header of column labels, then one line per row, CRLF-terminated. */
function gridCsv(grid: Grid, root: unknown): string {
  const header = grid.columns.map((column) => csvField(column.label, true)).join(",");
  const lines = grid.rows.map((row) =>
    grid.columns
      .map((column) => {
        const { text, isText } = cellText(cellOf(row, column), root);
        return csvField(text, isText);
      })
      .join(","),
  );
  return [header, ...lines].map((line) => `${line}\r\n`).join("");
}

const maxCsvSampleRows = 200;
const recordKinds: ReadonlySet<string> = new Set(["object", "instance"]);

function resolveRow(element: unknown, root: unknown): unknown {
  if (kindOf(element) !== "ref") return element;
  const target = refTarget(element);
  return target === undefined ? element : resolve(root, target)?.node;
}

/**
 * Lightweight O(1) sampled check for whether a value can be exported as CSV without building the CSV string or
 * allocating a full row list on large tables.
 */
export function canExportCsv(json: unknown, root: unknown = json): boolean {
  if (!Array.isArray(json)) return false;
  let end = json.length;
  while (end > 0 && kindOf(json[end - 1]) === "truncated") end -= 1;
  if (end < 2) return false;

  const sampleIndices: number[] = [];
  const head = Math.min(end, maxCsvSampleRows);
  for (let i = 0; i < head; i += 1) sampleIndices.push(i);
  if (end > head) sampleIndices.push(end - 1);

  const sampleNodes = sampleIndices.map((index) => resolveRow(json[index], root));
  const first = sampleNodes[0];

  if (Array.isArray(first)) {
    const width = first.length;
    return width > 0 && sampleNodes.every((node) => Array.isArray(node) && node.length === width);
  }

  const counts = new Map<string, number>();
  for (const node of sampleNodes) {
    if (!isJsonObject(node) || !recordKinds.has(kindOf(node))) return false;
    for (const key in node) {
      if (key !== "$class" && Object.hasOwn(node, key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return false;
  let shared = 0;
  for (const count of counts.values()) if (count === sampleNodes.length) shared += 1;
  return shared / counts.size >= 0.6;
}

/** The CSV of a value that reads as a grid (records or a matrix), or undefined for any other value. */
export function toCSV(json: unknown, root: unknown = json): string | undefined {
  const grid = gridOf(json, root);
  return grid === undefined ? undefined : gridCsv(grid, root);
}
