// cell.compare and notebook.export: a cell's last run against the one before it, read with core's
// compareRuns, and the notebook as one HTML page built with output-view's model, its outputs the
// runs the session holds (saved ones included) through the daemon's redaction, written into the workspace on request.
import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import type { CellId } from "@jsnb/core";
import { cellName, compareRuns, Execution, InvalidParams } from "@jsnb/core";
import { notebookToHTML } from "@jsnb/output-view/model";
import type { NotebookHtmlCell } from "@jsnb/output-view/model";
import { Marked } from "marked";
import { render as renderMermaidSvg } from "pele";

import { writeAtomically } from "../../files/atomicWrite.js";
import type { SessionContext } from "./context.js";
import { redactDeep } from "../../files/secrets/deep.js";
import { terminalStatuses, toExecution } from "./records.js";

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

export type ExportRequest = {
  readonly format?: "html" | "ts" | undefined;
  readonly outputs: boolean;
  readonly app?: boolean | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly path?: string | undefined;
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

/** Where an export goes: a relative `.html` or `.ts` path inside the workspace, never through a symbolic link. */
async function exportTarget(root: string, path: string, ext: ".html" | ".ts"): Promise<string> {
  if (isAbsolute(path) || !path.endsWith(ext))
    throw outside(path, `expected a relative ${ext} path`);
  const target = resolve(root, path);
  const realRoot = await realpath(root);
  if (!inside(root, target) || !inside(realRoot, await realAncestor(dirname(target))))
    throw outside(path, "leads outside the workspace");
  await mkdir(dirname(target), { recursive: true });
  if (!inside(realRoot, await realpath(dirname(target))))
    throw outside(path, "leads outside the workspace");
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

/** Exports server cells as a clean, runnable standalone TypeScript script. */
function exportScript(
  context: SessionContext,
  title: string,
  redact: (text: string) => string,
): string {
  const parts: string[] = [`// Exported from ${title} by nimbo`, ""];
  for (const record of context.cells.list()) {
    if (record.type === "markdown") {
      const heading = record.source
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

/** notebook.export: the page (or standalone `.ts` script), and the workspace-relative path it was written to when `path` was given. */
export async function exportNotebook(
  context: SessionContext,
  request: ExportRequest,
  redact: (text: string) => string,
): Promise<{ html: string; ts?: string; path?: string }> {
  const title = basename(context.ref).replace(/(?:\.nimbo\.ts|\.jsnb)$/u, "");
  if (request.format === "ts") {
    const ts = exportScript(context, title, redact);
    if (request.path === undefined) return { html: "", ts };
    const target = await exportTarget(context.root, request.path, ".ts");
    await writeAtomically(target, ts);
    return { html: "", ts, path: relative(context.root, target).split("\\").join("/") };
  }
  // the page's CSP blocks scripts already; a markdown cell's <script> is dropped so the page carries none
  const markdown = (source: string): string => {
    const parsed = exportMarked.parse(source);
    return (typeof parsed === "string" ? parsed : "").replace(
      /<script\b[^>]*>[\s\S]*?<\/script\s*>/giu,
      "",
    );
  };
  const html = notebookToHTML(exportCells(context, request.outputs, redact), {
    title,
    markdown,
    mermaid: mermaidSvg,
    ...(request.app === true ? { app: true } : {}),
    ...(request.theme === undefined ? {} : { theme: request.theme }),
  });
  if (request.path === undefined) return { html };
  const target = await exportTarget(context.root, request.path, ".html");
  await writeAtomically(target, html);
  return { html, path: relative(context.root, target).split("\\").join("/") };
}
