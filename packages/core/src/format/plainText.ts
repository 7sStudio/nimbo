// Plain-text `.nimbo.ts` notebook format: 100% valid TypeScript with `// %% [<type>]` cell markers.
// Markdown cells live in `/* ... */` block comments so TypeScript tooling, editors, and git diffs work natively.
import { DuplicateCellId, InvalidNotebook } from "../errors/format.js";
import type { JsnbError } from "../errors/jsnbError.js";
import type { CellType } from "../model/cell.js";
import { CellId } from "../model/ids.js";
import type { IdGenerator } from "../model/ids.js";
import type { DocumentCell, FileCellMeta, NotebookDocument } from "./schema.js";
import { currentVersion } from "./schema.js";

export type ParseOptions = {
  readonly ids: IdGenerator;
  readonly path?: string;
  /** The app version named in a NewerVersion message. */
  readonly appVersion?: string;
};

export type Parsed = {
  readonly doc: NotebookDocument;
  readonly warnings: readonly string[];
  readonly migrated: boolean;
  readonly assignedIds: boolean;
};

export type ParseResult =
  { readonly ok: true; readonly value: Parsed } | { readonly ok: false; readonly error: JsnbError };

const emptyHeader = "// nimbo notebook";
const headerPattern = /^\/\/ %%\s+\[(server|client|markdown)\](?:\s+(.*))?$/u;
const codeEscapePattern = /^\/\/ (\\*)%%(\s+\[)/u;
const codeUnescapePattern = /^\/\/ \\(\\*%%\s+\[)/u;

// Bijective backslash-doubling escapes so user code holding `// \%% [` or markdown holding `*\/` round-trips intact.
const escapeCode = (source: string): string =>
  source
    .split("\n")
    .map((line) => line.replace(codeEscapePattern, "// \\$1%%$2"))
    .join("\n");

const unescapeCode = (source: string): string =>
  source
    .split("\n")
    .map((line) => line.replace(codeUnescapePattern, "// $1"))
    .join("\n");

const escapeMarkdown = (source: string): string => source.replace(/\*(\\*)\//gu, "*\\$1/");
const unescapeMarkdown = (source: string): string => source.replace(/\*\\(\\*)\//gu, "*$1/");

function formatHeader(cell: DocumentCell): string {
  const parts = [`// %% [${cell.type}]`, `id=${cell.id}`];
  if (typeof cell.meta.title === "string" && cell.meta.title !== "")
    parts.push(`title=${JSON.stringify(cell.meta.title)}`);
  if (cell.meta.manual === true) parts.push("manual");
  return parts.join(" ");
}

function formatCell(cell: DocumentCell): string {
  const header = formatHeader(cell);
  if (cell.source === "") return header;
  if (cell.type === "markdown") return `${header}\n/*\n${escapeMarkdown(cell.source)}\n*/`;
  return `${header}\n${escapeCode(cell.source)}`;
}

/** Deterministic plain-text `.nimbo.ts` serialization: valid TypeScript with durable metadata only. */
export function serializePlainText(doc: NotebookDocument): string {
  if (doc.cells.length === 0) return `${emptyHeader}\n`;
  return `${doc.cells.map(formatCell).join("\n\n")}\n`;
}

type ParsedAttrs = {
  readonly id?: string;
  readonly meta: FileCellMeta;
  readonly error?: string;
};

/** Parses space-separated header attributes: `id=c_xxxxxx`, `title="..."`, `manual`. */
function parseAttrs(raw: string): ParsedAttrs {
  let id: string | undefined;
  let title: string | undefined;
  let manual: boolean | undefined;
  let index = 0;
  const text = raw.trim();
  while (index < text.length) {
    while (index < text.length && text[index] === " ") index += 1;
    if (index >= text.length) break;
    if (text.startsWith("id=", index)) {
      const end = text.indexOf(" ", index);
      const value = end === -1 ? text.slice(index + 3) : text.slice(index + 3, end);
      const checked = CellId.safeParse(value);
      if (!checked.success) return { meta: {}, error: `invalid cell id "${value}"` };
      id = checked.data;
      index = end === -1 ? text.length : end;
      continue;
    }
    if (text.startsWith('title="', index)) {
      let cursor = index + 7;
      let escaped = false;
      while (cursor < text.length) {
        const ch = text[cursor];
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') break;
        cursor += 1;
      }
      if (cursor >= text.length || text[cursor] !== '"')
        return { meta: {}, error: "unterminated title string in cell header" };
      const literal = text.slice(index + 6, cursor + 1);
      try {
        const parsed: unknown = JSON.parse(literal);
        if (typeof parsed !== "string") return { meta: {}, error: "invalid title in cell header" };
        title = parsed;
      } catch {
        return { meta: {}, error: "invalid title escape in cell header" };
      }
      index = cursor + 1;
      continue;
    }
    if (
      text.startsWith("manual", index) &&
      (index + 6 === text.length || text[index + 6] === " ")
    ) {
      manual = true;
      index += 6;
      continue;
    }
    const end = text.indexOf(" ", index);
    const unknown = end === -1 ? text.slice(index) : text.slice(index, end);
    return { meta: {}, error: `unknown cell header attribute "${unknown}"` };
  }
  const meta: FileCellMeta = {
    ...(title === undefined ? {} : { title }),
    ...(manual === true ? { manual: true } : {}),
  };
  return id === undefined ? { meta } : { id, meta };
}

const multilineBlockComment = /^\/\*\n([\s\S]*)\n\*\/\s*$/u;
const inlineBlockComment = /^\/\*([\s\S]*)\*\/\s*$/u;

function unwrapMarkdown(body: string): string {
  if (body === "") return "";
  const multiline = multilineBlockComment.exec(body);
  if (multiline !== null) {
    return unescapeMarkdown(multiline[1] ?? "");
  }
  const inline = inlineBlockComment.exec(body);
  if (inline !== null) {
    return unescapeMarkdown((inline[1] ?? "").trim());
  }
  const lines = body.split("\n");
  if (lines.every((line) => line.startsWith("// ") || line === "//")) {
    return lines.map((line) => (line === "//" ? "" : line.slice(3))).join("\n");
  }
  return unescapeMarkdown(body);
}

function freshId(ids: IdGenerator, used: Set<string>): string {
  let id = ids.cell();
  while (used.has(id)) id = ids.cell();
  used.add(id);
  return id;
}

type RawSection = {
  readonly line: number;
  readonly type: CellType;
  readonly attrs: ParsedAttrs;
  readonly bodyLines: string[];
};

const isCellType = (value: string): value is CellType =>
  value === "server" || value === "client" || value === "markdown";

/** Parses a plain-text `.nimbo.ts` notebook into a `NotebookDocument`. */
export function parsePlainText(text: string, options: ParseOptions): ParseResult {
  const withoutBom = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const normalized = withoutBom.replace(/\r\n?/gu, "\n");
  const withoutFinalNewline = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const lines = withoutFinalNewline === "" ? [] : withoutFinalNewline.split("\n");

  const sections: RawSection[] = [];
  let current: RawSection | undefined;
  let inMarkdownComment = false;

  for (const [index, line] of lines.entries()) {
    if (inMarkdownComment) {
      current?.bodyLines.push(line);
      if (line.includes("*/")) inMarkdownComment = false;
      continue;
    }
    const match = headerPattern.exec(line);
    if (match) {
      const rawType = match[1] ?? "";
      if (!isCellType(rawType)) continue;
      const attrs = parseAttrs(match[2] ?? "");
      if (attrs.error !== undefined) {
        return {
          ok: false,
          error: new InvalidNotebook({
            ...(options.path === undefined ? {} : { path: options.path }),
            issues: [{ path: `line ${String(index + 1)}`, message: attrs.error }],
          }),
        };
      }
      current = { line: index + 1, type: rawType, attrs, bodyLines: [] };
      sections.push(current);
      continue;
    }
    if (current !== undefined) {
      if (
        current.type === "markdown" &&
        current.bodyLines.every((existing) => existing.trim() === "")
      ) {
        const trimmedStart = line.trimStart();
        if (trimmedStart.startsWith("/*") && !trimmedStart.slice(2).includes("*/")) {
          inMarkdownComment = true;
        }
      }
      current.bodyLines.push(line);
    }
  }

  if (sections.length === 0) {
    const trimmed = withoutFinalNewline.trim();
    if (trimmed === "" || trimmed === emptyHeader) {
      return {
        ok: true,
        value: {
          doc: { version: currentVersion, cells: [], extra: {} },
          warnings: [],
          migrated: false,
          assignedIds: false,
        },
      };
    }
    const id = options.ids.cell();
    return {
      ok: true,
      value: {
        doc: {
          version: currentVersion,
          cells: [{ id, type: "server", source: withoutFinalNewline, meta: {}, extra: {} }],
          extra: {},
        },
        warnings: [],
        migrated: false,
        assignedIds: true,
      },
    };
  }

  const positions = new Map<string, number[]>();
  for (const [index, section] of sections.entries()) {
    const id = section.attrs.id;
    if (id !== undefined) positions.set(id, [...(positions.get(id) ?? []), index]);
  }
  for (const [id, at] of positions) {
    if (at.length > 1) return { ok: false, error: new DuplicateCellId({ id, positions: at }) };
  }

  const used = new Set(sections.flatMap((s) => (s.attrs.id === undefined ? [] : [s.attrs.id])));
  let assignedIds = false;
  const cells: DocumentCell[] = sections.map((section, index) => {
    const id = section.attrs.id ?? freshId(options.ids, used);
    if (section.attrs.id === undefined) assignedIds = true;
    const rawLines = [...section.bodyLines];
    // Strip the single blank separator line between consecutive cell blocks.
    if (index < sections.length - 1 && rawLines.at(-1) === "") rawLines.pop();
    const rawBody = rawLines.join("\n");
    const source = section.type === "markdown" ? unwrapMarkdown(rawBody) : unescapeCode(rawBody);
    return {
      id,
      type: section.type,
      source,
      meta: section.attrs.meta,
      extra: {},
    };
  });

  return {
    ok: true,
    value: {
      doc: { version: currentVersion, cells, extra: {} },
      warnings: [],
      migrated: false,
      assignedIds,
    },
  };
}
