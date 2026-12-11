// The four formats of `nimbo outputs`: pretty, the tree the page shows (output-view's model); json, the
// plain JSON of the value; ndjson, one line per item of an array (one line for anything else); csv, for tables only
// (outputsCsv.ts: non-empty arrays of records or of arrays of one length), any other value NotTabular.
import { toJSON, toNDJSON } from "@jsnb/output-view/model";

import { NotTabular } from "../errors/output.js";
import { treeLines } from "../render/tree.js";
import { valueCsv } from "./outputsCsv.js";

export const formats = ["pretty", "json", "ndjson", "csv"] as const;
export type Format = (typeof formats)[number];

/** A wire-form value in a format; `cell` (and `query`, the mode of the query it answers) names it if it is no table. */
export function valueText(json: unknown, format: Format, cell: string, query?: string): string {
  if (format === "pretty") return `${treeLines(json).join("\n")}\n`;
  if (format === "json") return toJSON(json);
  if (format === "ndjson") return toNDJSON(json);
  const csv = valueCsv(json);
  if (csv === undefined)
    throw new NotTabular(query === undefined ? { cell, format } : { cell, format, query });
  return csv;
}

export type QueryOutput = {
  readonly mode: "filter" | "jsonpath";
  readonly result: {
    readonly paths?: readonly string[] | undefined;
    readonly value?: unknown;
  };
};

/** JSONPath and Filter, pretty: each selected path, then its node's tree under it. */
function selectionText(output: QueryOutput): string {
  const paths = output.result.paths ?? [];
  const nodes: readonly unknown[] = Array.isArray(output.result.value) ? output.result.value : [];
  return paths
    .map((path, index) => [path, ...treeLines(nodes[index]).map((line) => `  ${line}`)].join("\n"))
    .map((block) => `${block}\n`)
    .join("");
}

/** A query's answer in a format. */
export function queryText(output: QueryOutput, format: Format, cell: string): string {
  const { mode, result } = output;
  if (format === "pretty") return selectionText(output);
  return valueText(result.value ?? [], format, cell, mode);
}
