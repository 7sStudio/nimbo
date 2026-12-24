// cell.compare and notebook.export: a cell's last run against the one before it, read with core's
// compareRuns, and the notebook exported as HTML (full, App Mode, or code-only), GitHub-Flavored
// Markdown, or a standalone TypeScript script, with outputs passed through the daemon's redaction.
import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import type { CellId, ErrorInfo, Output } from "@jsnb/core";
import { cellName, compareRuns, Execution, InvalidParams } from "@jsnb/core";
import {
  cellOf,
  errorModel,
  gridOf,
  mergeStreams,
  notebookToHTML,
  stripAnsi,
  toJSON,
  toPlain,
} from "@jsnb/output-view/model";
import type { Grid, NotebookHtmlCell } from "@jsnb/output-view/model";
import { Marked } from "marked";
import { render as renderMermaidSvg } from "pele";

import { writeAtomically } from "../../files/atomicWrite.js";
import type { CellRecord } from "./records.js";
import type { SessionContext } from "./context.js";
import { redactDeep } from "../../files/secrets/deep.js";
import { terminalStatuses, toExecution } from "./records.js";

const maxMarkdownTableRows = 50;
const maxMarkdownTableCols = 20;
const maxMarkdownCellChars = 120;
const maxMarkdownBlockChars = 16_000;
const tableMime = "application/vnd.jsnb.table+json";
const httpMime = "application/vnd.nimbo.http+json";

/** cell.compare: null comparison until the cell has a finished run and one before it. */
export function compareCell(context: SessionContext, cell: CellId, limit: number) {
  const record = context.cells.require(cell);
  const last = record.last && terminalStatuses.has(record.last.status) ? record.last : undefined;
  const current = last ?? record.previous;
  const previous = last ? record.previous : undefined;
  return {
    comparison:
      current !== undefined && previous !== undefined
        ? compareRuns(previous, current, limit)
        : null,
    previous: previous === undefined ? null : toExecution(previous),
    current: current === undefined ? null : toExecution(current),
  };
}

type ExportFormat = "html" | "htmlApp" | "htmlCode" | "ts" | "markdown";

export type ExportRequest = {
  readonly format?: ExportFormat | undefined;
  readonly outputs: boolean;
  readonly app?: boolean | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly path?: string | undefined;
};

export type ExportResult = {
  readonly html: string;
  readonly ts?: string;
  readonly markdown?: string;
  readonly path?: string;
};

/** The notebook's cells as the export page takes them. */
function exportCells(
  context: SessionContext,
  outputs: boolean,
  redact: (text: string) => string,
): NotebookHtmlCell[] {
  return context.cells.list().map((record) => {
    const run =
      record.last && terminalStatuses.has(record.last.status) ? record.last : record.previous;
    const base = {
      id: record.id,
      type: record.type,
      source: redact(record.source),
      ...(record.type === "markdown" ? {} : { name: cellName(record, record.analysis, []) }),
    };
    if (!outputs || run === undefined || record.type === "markdown") return base;
    // a page's own outputs and saved runs pass the redaction again here
    const execution = Execution.parse(redactDeep(toExecution(run), redact));
    return {
      ...base,
      outputs: execution.outputs,
      status: execution.status,
      ...(execution.durationMs === undefined ? {} : { durationMs: execution.durationMs }),
      ...(execution.requestedBy === undefined ? {} : { requestedBy: execution.requestedBy }),
      ...(execution.error === undefined ? {} : { error: execution.error }),
    };
  });
}

const outside = (path: string, message: string): InvalidParams =>
  new InvalidParams({ issues: [{ path: ["path"], message: `${path}: ${message}` }] });

const inside = (from: string, to: string): boolean => {
  const rest = relative(from, to);
  return !rest.startsWith("..") && !isAbsolute(rest);
};

/** The real path of `path`'s nearest folder that exists. */
async function realAncestor(path: string): Promise<string> {
  const real = await realpath(path).catch(() => undefined);
  if (real !== undefined) return real;
  const up = dirname(path);
  return up === path ? path : realAncestor(up);
}

const hasProtectedSegment = (relPath: string): boolean =>
  relPath.split(/[\\/]+/u).some((segment) => segment === ".nimbo" || segment === ".git");

/** Where an export goes: a relative `.html`, `.ts`, or `.md` path inside the workspace, never overwriting a notebook or writing into `.nimbo/`/`.git/`. */
async function exportTarget(
  root: string,
  path: string,
  ext: ".html" | ".ts" | ".md",
): Promise<string> {
  if (isAbsolute(path) || !path.endsWith(ext))
    throw outside(path, `expected a relative ${ext} path`);
  const lower = path.toLowerCase();
  if (lower.endsWith(".nimbo.ts") || lower.endsWith(".jsnb"))
    throw outside(path, "cannot overwrite a notebook file");
  const target = resolve(root, path);
  const realRoot = await realpath(root);
  const ancestor = await realAncestor(dirname(target));
  if (!inside(root, target) || !inside(realRoot, ancestor))
    throw outside(path, "leads outside the workspace");
  if (
    hasProtectedSegment(relative(root, target)) ||
    hasProtectedSegment(relative(realRoot, ancestor))
  )
    throw outside(path, "cannot write into .nimbo or .git");
  await mkdir(dirname(target), { recursive: true });
  const realDir = await realpath(dirname(target));
  if (!inside(realRoot, realDir)) throw outside(path, "leads outside the workspace");
  if (hasProtectedSegment(relative(realRoot, realDir)))
    throw outside(path, "cannot write into .nimbo or .git");
  const stats = await lstat(target).catch(() => undefined);
  if (stats?.isSymbolicLink() === true || stats?.isDirectory() === true)
    throw outside(path, "is a link or a folder");
  return target;
}

/** Renders Mermaid diagram markup via Pele synchronously; undefined when Pele cannot parse it. */
function mermaidSvg(source: string): string | undefined {
  try {
    const result = renderMermaidSvg(source);
    return result.svg.trimStart().startsWith("<svg") ? result.svg : undefined;
  } catch {
    return undefined;
  }
}

const exportMarked = new Marked({
  gfm: true,
  breaks: false,
  async: false,
  renderer: {
    code({ text, lang }) {
      if ((lang ?? "").trim().toLowerCase() === "mermaid") {
        const svg = mermaidSvg(text);
        if (svg !== undefined) return `<div class="jsnb-mermaid">${svg}</div>\n`;
      }
      return false;
    },
  },
});

const needsNimbo = (name: string): string =>
  `const ${name}: any = () => { throw new Error("${name} works in nimbo only: nimbo run --all"); };`;

/** What a cell finds in nimbo's kernel and not in Node, as a script can do it: a display is printed. */
const kernelNames: Readonly<Record<string, string>> = {
  env: "const env = process.env;",
  display:
    'const display: any = new Proxy({}, { get: (_, kind) => (value: unknown) => kind === "table" ? console.table(value) : console.log(value) });',
  emit: "const emit = (..._event: unknown[]): void => {};",
  route: needsNimbo("route"),
  routeUrl: needsNimbo("routeUrl"),
  sql: 'const sql: any = new Proxy(() => {}, { get: () => sql, apply: () => { throw new Error("sql works in nimbo only: nimbo run --all"); } });',
};

/** The kernel's names the cells use and do not define themselves. */
function scriptStubs(cells: readonly CellRecord[]): string[] {
  const own = new Set(cells.flatMap((cell) => cell.analysis.defines));
  return Object.entries(kernelNames).flatMap(([name, stub]) =>
    !own.has(name) &&
    cells.some((cell) => new RegExp(`(?<![\\w$.])${name}\\b`, "u").test(cell.source))
      ? [stub]
      : [],
  );
}

/** Exports server cells as a clean, runnable standalone TypeScript script. */
function exportScript(
  context: SessionContext,
  title: string,
  redact: (text: string) => string,
): string {
  const parts: string[] = [`// Exported from ${title} by nimbo`, ""];
  const stubs = scriptStubs(context.cells.list().filter((record) => record.type === "server"));
  if (stubs.length > 0) parts.push(...stubs, "");
  for (const record of context.cells.list()) {
    if (record.type === "markdown") {
      const heading = redact(record.source)
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("#"));
      if (heading !== undefined) parts.push(`// ${heading.replace(/^#+\s*/u, "")}`);
      continue;
    }
    if (record.type !== "server") continue;
    const code = redact(record.source).trimEnd();
    if (code === "") continue;
    parts.push(code, "");
  }
  return `${parts.join("\n").trimEnd()}\n`;
}

/** Wraps text in a Markdown code fence longer than any backtick run inside the body. */
function fenced(lang: string, body: string): string {
  const trimmed = body.replace(/\n+$/u, "");
  let longest = 0;
  for (const match of trimmed.matchAll(/`+/gu)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${trimmed}\n${fence}`;
}

function capText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… (truncated)`;
}

function escapeTableCell(value: string): string {
  const singleLine = value.replace(/\r?\n/gu, " ").replace(/\|/gu, "\\|").trim();
  return singleLine.length > maxMarkdownCellChars
    ? `${singleLine.slice(0, maxMarkdownCellChars - 1)}…`
    : singleLine;
}

function formatCellValue(value: unknown): string {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "string") return escapeTableCell(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return escapeTableCell(JSON.stringify(value));
  } catch {
    return "[unserializable]";
  }
}

function renderGfmTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  omittedRows: number,
  omittedCols: number,
): string {
  const lines = [
    `| ${headers.map(escapeTableCell).join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
  const notes: string[] = [];
  if (omittedRows > 0)
    notes.push(`showing ${String(rows.length)} of ${String(rows.length + omittedRows)} rows`);
  if (omittedCols > 0) notes.push(`${String(omittedCols)} more columns omitted`);
  if (notes.length > 0) lines.push("", `_${notes.join("; ")}._`);
  return lines.join("\n");
}

function gridToMarkdown(grid: Grid, root: unknown): string {
  const shownCols = grid.columns.slice(0, maxMarkdownTableCols);
  const shownRows = grid.rows.slice(0, maxMarkdownTableRows);
  const headers = shownCols.map((col) => col.label);
  const body = shownRows.map((row) =>
    shownCols.map((col) => {
      const cell = cellOf(row, col);
      return cell.present ? formatCellValue(toPlain(cell.node, root)) : "";
    }),
  );
  return renderGfmTable(
    headers,
    body,
    grid.rows.length - shownRows.length + grid.omitted,
    grid.columns.length - shownCols.length,
  );
}

/** Formats an explicit `display.table(...)` payload, including single-row arrays of objects. */
function tablePayloadToMarkdown(parsed: unknown): string | undefined {
  const grid = gridOf(parsed);
  if (grid !== undefined) return gridToMarkdown(grid, parsed);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const records: Record<string, unknown>[] = [];
  const keys = new Set<string>();
  for (const rawItem of parsed) {
    const item: unknown = rawItem;
    if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
    const rec: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (k === "$class") continue;
      keys.add(k);
      rec[k] = v;
    }
    records.push(rec);
  }
  const allCols = [...keys];
  if (allCols.length === 0) return undefined;
  const shownCols = allCols.slice(0, maxMarkdownTableCols);
  const shownRows = records.slice(0, maxMarkdownTableRows);
  return renderGfmTable(
    shownCols,
    shownRows.map((rec) => shownCols.map((col) => formatCellValue(rec[col]))),
    records.length - shownRows.length,
    allCols.length - shownCols.length,
  );
}

function errorToMarkdown(error: ErrorInfo): string {
  const model = errorModel(error);
  const lines = [`> **Error (\`${model.name}\`)**: ${model.message}`];
  const raw = error.raw.trim();
  if (raw !== "") {
    lines.push(">");
    for (const line of fenced("text", capText(raw, maxMarkdownBlockChars)).split("\n"))
      lines.push(`> ${line}`);
  }
  return lines.join("\n");
}

function httpToMarkdown(data: string): string {
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== "object" || parsed === null) return fenced("text", data);
    const rawMethod: unknown = Reflect.get(parsed, "method");
    const rawUrl: unknown = Reflect.get(parsed, "url");
    const rawStatus: unknown = Reflect.get(parsed, "status");
    const rawStatusText: unknown = Reflect.get(parsed, "statusText");
    const method = typeof rawMethod === "string" ? rawMethod : "GET";
    const url = typeof rawUrl === "string" ? rawUrl : "";
    const status = typeof rawStatus === "number" ? String(rawStatus) : "";
    const statusText = typeof rawStatusText === "string" ? rawStatusText : "";
    const summary = `**${[method, status, statusText].filter(Boolean).join(" ")}**${url === "" ? "" : ` \`${url}\``}`;
    const bodyKind: unknown = Reflect.get(parsed, "bodyKind");
    const body: unknown = Reflect.get(parsed, "body");
    if (bodyKind === "json") {
      return `${summary}\n\n${fenced("json", capText(toJSON(body).trimEnd(), maxMarkdownBlockChars))}`;
    }
    if (typeof body === "string" && body.trim() !== "") {
      return `${summary}\n\n${fenced("text", capText(body, maxMarkdownBlockChars))}`;
    }
    return summary;
  } catch {
    return fenced("text", capText(data, maxMarkdownBlockChars));
  }
}

function displayToMarkdown(output: Extract<Output, { readonly kind: "display" }>): string {
  if (output.mime === "text/markdown") return output.data.trim();
  if (output.mime === "text/vnd.mermaid") return fenced("mermaid", output.data.trim());
  if (output.mime === tableMime) {
    try {
      const parsed: unknown = JSON.parse(output.data);
      const table = tablePayloadToMarkdown(parsed);
      if (table !== undefined) return table;
      return fenced("json", capText(toJSON(parsed).trimEnd(), maxMarkdownBlockChars));
    } catch {
      return fenced("text", capText(output.data, maxMarkdownBlockChars));
    }
  }
  if (output.mime === "application/json") {
    try {
      const parsed: unknown = JSON.parse(output.data);
      const grid = gridOf(parsed);
      if (grid !== undefined) return gridToMarkdown(grid, parsed);
      return fenced("json", capText(toJSON(parsed).trimEnd(), maxMarkdownBlockChars));
    } catch {
      return fenced("text", capText(output.data, maxMarkdownBlockChars));
    }
  }
  if (output.mime === httpMime) return httpToMarkdown(output.data);
  if (output.mime === "text/plain")
    return fenced("text", capText(stripAnsi(output.data), maxMarkdownBlockChars));
  if (output.mime === "text/html")
    return fenced("html", capText(output.data.trim(), maxMarkdownBlockChars));
  if (output.mime.startsWith("image/")) {
    const trimmed = output.data.trim();
    if (/^(data:image\/|https:\/\/)/iu.test(trimmed)) return `![${output.mime}](${trimmed})`;
    if (output.mime === "image/svg+xml" && trimmed.startsWith("<"))
      return `_SVG image output (${String(trimmed.length)} bytes)_`;
    return `_Embedded image output (${output.mime})_`;
  }
  return fenced("text", capText(output.data, maxMarkdownBlockChars));
}

function outputToMarkdown(output: Output): string {
  switch (output.kind) {
    case "stream": {
      const text = stripAnsi(output.text).replace(/\n+$/u, "");
      if (text === "") return "";
      return fenced("text", capText(text, maxMarkdownBlockChars));
    }
    case "value": {
      const grid = gridOf(output.json);
      if (grid !== undefined) return gridToMarkdown(grid, output.json);
      const jsonText = toJSON(output.json).trimEnd();
      return fenced("json", capText(jsonText, maxMarkdownBlockChars));
    }
    case "display":
      return displayToMarkdown(output);
    case "dom": {
      const text = output.text.trim();
      if (text !== "") return fenced("text", capText(text, maxMarkdownBlockChars));
      const html = output.html.trim();
      return html === "" ? "" : fenced("html", capText(html, maxMarkdownBlockChars));
    }
    case "event": {
      const head = `> **Event** \`${output.name}\` (${output.at})`;
      const payload = toJSON(output.data).trimEnd();
      return payload === "null"
        ? head
        : `${head}\n\n${fenced("json", capText(payload, maxMarkdownBlockChars))}`;
    }
    case "error":
      return errorToMarkdown(output.error);
  }
}

function cellOutputsToMarkdown(cell: NotebookHtmlCell): string[] {
  const outputs = cell.outputs ?? [];
  const blocks = mergeStreams(outputs.map((output, index) => ({ output, index })))
    .map(({ output }) => outputToMarkdown(output))
    .filter((block) => block !== "");
  const hasError = outputs.some((output) => output.kind === "error");
  if (cell.error !== undefined && !hasError) blocks.push(errorToMarkdown(cell.error));
  return blocks;
}

/** Exports the notebook as GitHub-Flavored Markdown with fenced code and rendered outputs. */
function exportMarkdown(cells: readonly NotebookHtmlCell[], title: string): string {
  const sections: string[] = [`# ${title}`];
  const hasBothRealms =
    cells.some((cell) => cell.type === "server") && cells.some((cell) => cell.type === "client");
  for (const cell of cells) {
    if (cell.type === "markdown") {
      const body = cell.source.trim();
      if (body !== "") sections.push(body);
      continue;
    }
    const parts: string[] = [];
    if (cell.type === "client" || hasBothRealms) {
      const realmLabel = cell.type === "client" ? "Client" : "Server";
      const label =
        cell.name !== undefined && cell.name !== "" ? `${realmLabel} · ${cell.name}` : realmLabel;
      parts.push(`<!-- ${cell.type} -->\n_${label}_`);
    }
    const code = cell.source.trimEnd();
    if (code !== "") parts.push(fenced("ts", code));
    for (const out of cellOutputsToMarkdown(cell)) parts.push(out);
    if (parts.length > 0) sections.push(parts.join("\n\n"));
  }
  return `${sections.join("\n\n")}\n`;
}

/** notebook.export: HTML (full, App Mode, or code-only), Markdown (`.md`), or standalone `.ts` script. */
export async function exportNotebook(
  context: SessionContext,
  request: ExportRequest,
  redact: (text: string) => string,
): Promise<ExportResult> {
  const title = basename(context.ref).replace(/(?:\.nimbo\.ts|\.jsnb)$/u, "");
  const format = request.format ?? "html";
  if (format === "ts") {
    const ts = exportScript(context, title, redact);
    if (request.path === undefined) return { html: "", ts };
    const target = await exportTarget(context.root, request.path, ".ts");
    await writeAtomically(target, ts);
    return { html: "", ts, path: relative(context.root, target).split("\\").join("/") };
  }
  if (format === "markdown") {
    const markdown = exportMarkdown(exportCells(context, request.outputs, redact), title);
    if (request.path === undefined) return { html: "", markdown };
    const target = await exportTarget(context.root, request.path, ".md");
    await writeAtomically(target, markdown);
    return { html: "", markdown, path: relative(context.root, target).split("\\").join("/") };
  }
  // the page's CSP blocks scripts already; a markdown cell's <script> is dropped so the page carries none
  const markdown = (source: string): string => {
    const parsed = exportMarked.parse(source);
    return (typeof parsed === "string" ? parsed : "").replace(
      /<script\b[^>]*>[\s\S]*?<\/script\s*>/giu,
      "",
    );
  };
  const app = format === "htmlApp" ? true : format === "htmlCode" ? false : request.app === true;
  const includeOutputs =
    format === "htmlCode" ? false : format === "htmlApp" ? true : request.outputs;
  const html = notebookToHTML(exportCells(context, includeOutputs, redact), {
    title,
    markdown,
    mermaid: mermaidSvg,
    ...(app ? { app: true } : {}),
    ...(request.theme === undefined ? {} : { theme: request.theme }),
  });
  if (request.path === undefined) return { html };
  const target = await exportTarget(context.root, request.path, ".html");
  await writeAtomically(target, html);
  return { html, path: relative(context.root, target).split("\\").join("/") };
}
