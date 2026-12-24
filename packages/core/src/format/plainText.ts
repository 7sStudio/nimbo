// Plain-text `.nimbo.ts` notebook format: 100% valid TypeScript with `// %% [<type>]` cell markers.
// Markdown cells live in `/* ... */` block comments so TypeScript tooling, editors, and git diffs work natively.
import { InvalidNotebook } from "../errors/format.js";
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
  /** The cells the text gave no usable id (none, an invalid one, or one another cell has): each got a new one. */
  readonly freshIds: ReadonlySet<string>;
};

export type ParseResult =
  { readonly ok: true; readonly value: Parsed } | { readonly ok: false; readonly error: JsnbError };

const emptyHeader = "// nimbo notebook";
const headerPattern = /^\/\/ %%\s+\[(server|client|markdown)\](?:\s+(.*))?$/su;
const codeEscapePattern = /^\/\/ (\\*)%%(\s+\[)/u;
const codeUnescapePattern = /^\/\/ \\(\\*%%\s+\[)/u;

/** A cell's line ends as the file has them: a `\r` would come back as a new line, and could start a marker there. */
const lineFeeds = (source: string): string => source.replace(/\r\n?/gu, "\n");

// Bijective backslash-doubling escapes so user code holding `// \%% [` or markdown holding `*\/` round-trips intact.
const escapeCode = (source: string): string =>
  lineFeeds(source)
    .split("\n")
    .map((line) => line.replace(codeEscapePattern, "// \\$1%%$2"))
    .join("\n");

const unescapeCode = (source: string): string =>
  source
    .split("\n")
    .map((line) => line.replace(codeUnescapePattern, "// $1"))
    .join("\n");

const escapeMarkdown = (source: string): string =>
  lineFeeds(source).replace(/\*(\\*)\//gu, "*\\$1/");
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
      id = CellId.safeParse(value).data; // an invalid one is no id: the cell gets a new one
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

/** The code above the first marker, kept as a server cell of its own; undefined when there is only the file's header. */
function preambleOf(lines: readonly string[]): RawSection | undefined {
  const body = lines.filter((line) => line !== emptyHeader);
  while (body[0]?.trim() === "") body.shift();
  while (body.at(-1)?.trim() === "") body.pop();
  if (body.length === 0) return undefined;
  // the blank line that parts it from the next cell, as between any two
  return { line: 1, type: "server", attrs: { meta: {} }, bodyLines: [...body, ""] };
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
  const above: string[] = [];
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
    } else above.push(line);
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
          freshIds: new Set(),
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
        freshIds: new Set([id]),
      },
    };
  }

  const preamble = preambleOf(above);
  if (preamble !== undefined) sections.unshift(preamble);

  const used = new Set(sections.flatMap((s) => (s.attrs.id === undefined ? [] : [s.attrs.id])));
  const taken = new Set<string>();
  const freshIds = new Set<string>();
  const warnings: string[] = [];
  const idOf = (section: RawSection): string => {
    const { id } = section.attrs;
    if (id !== undefined && !taken.has(id)) {
      taken.add(id);
      return id;
    }
    const fresh = freshId(options.ids, used);
    freshIds.add(fresh);
    if (id !== undefined)
      warnings.push(`line ${String(section.line)}: another cell has the id ${id}; now ${fresh}`);
    return fresh;
  };
  const cells: DocumentCell[] = sections.map((section, index) => {
    const id = idOf(section);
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
      warnings,
      migrated: false,
      freshIds,
    },
  };
}
