// Every help page, laid out the same way: a page is blocks (prose, headings, aligned rows of names and descriptions,
// lists of names), built by the generated help or read from a shortcut's hand-written text, then wrapped to the
// terminal's width with hanging indents and styled when the stream takes colour.
import type { Writable } from "node:stream";

import type { Styles } from "./colour.js";
import { colourOn, stylesOf } from "./colour.js";
import type { Io } from "./io.js";
import { write } from "./io.js";

export type Row = readonly [name: string, text: string];

export type Block =
  | { readonly kind: "text"; readonly text: string; readonly indent?: number }
  | { readonly kind: "note"; readonly text: string; readonly indent?: number }
  | { readonly kind: "heading"; readonly text: string }
  | {
      readonly kind: "rows";
      readonly rows: readonly Row[];
      readonly indent?: number;
      readonly pad?: number;
    }
  | { readonly kind: "names"; readonly names: readonly string[]; readonly indent?: number }
  | { readonly kind: "blank" };

/** A help page: blocks, or a shortcut's text, which `parseHelp` reads into blocks. */
export type HelpPage = string | readonly Block[];

export const text = (value: string, indent = 0): Block => ({ kind: "text", text: value, indent });
export const note = (value: string, indent = 0): Block => ({ kind: "note", text: value, indent });
export const heading = (value: string): Block => ({ kind: "heading", text: value });
export const rows = (value: readonly Row[], indent = 2, pad = 0): Block => ({
  kind: "rows",
  rows: value,
  indent,
  pad,
});
export const names = (value: readonly string[], indent = 2): Block => ({
  kind: "names",
  names: value,
  indent,
});
export const blank: Block = { kind: "blank" };

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** `name   text` split at the first run of two spaces or more; a line without one is a name alone. */
function rowOf(content: string): Row {
  const gap = /\s{2,}/u.exec(content);
  return gap === null
    ? [content, ""]
    : [content.slice(0, gap.index), content.slice(gap.index + gap[0].length)];
}

/** The first line (and the lines it runs on to) as `nimbo x <args>: summary`: the summary, then a Usage section. */
function titleBlocks(title: string): Block[] {
  const colon = title.indexOf(": ");
  if (!title.startsWith("nimbo") || colon === -1) return [text(title)];
  return [
    text(title.slice(colon + 2)),
    blank,
    heading("Usage:"),
    rows([[title.slice(0, colon), ""]]),
  ];
}

/** A page's line naming the API commands behind it, for someone scripting: shown dim, under the rest. */
const apiPrefix = "API: ";

/**
 * A hand-written help read into blocks: its first lines the title, a line alone before indented ones ending in `:` a
 * heading, indented lines rows (a deeper indent carries the row above on), a paragraph starting `API: ` a note, any
 * other lines prose, joined and wrapped again by the renderer.
 */
function parseHelp(source: string): Block[] {
  const lines = source.replace(/\n+$/u, "").split("\n");
  const titleEnd = lines.findIndex(
    (line, index) => index > 0 && (line === "" || indentOf(line) > 0),
  );
  const end = titleEnd === -1 ? lines.length : titleEnd;
  const blocks: Block[] = titleBlocks(lines.slice(0, end).join(" "));
  type Open =
    | { kind: "text"; lines: string[] }
    | { kind: "rows"; rows: [string, string][]; indent: number }
    | undefined;
  let open: Open;
  const close = (): void => {
    if (open?.kind === "text") {
      const joined = open.lines.join(" ");
      blocks.push(joined.startsWith(apiPrefix) ? note(joined) : text(joined));
    }
    if (open?.kind === "rows") blocks.push(rows(open.rows, open.indent));
    open = undefined;
  };
  for (const [offset, line] of lines.slice(end).entries()) {
    const previous = lines[end + offset - 1] ?? "";
    const next = lines[end + offset + 1] ?? "";
    if (line.trim() === "") {
      close();
      blocks.push(blank);
    } else if (indentOf(line) > 0) {
      const indent = indentOf(line);
      const last = open?.kind === "rows" ? open.rows.at(-1) : undefined;
      if (open?.kind === "rows" && last !== undefined && indent > open.indent) {
        last[1] = last[1] === "" ? line.trim() : `${last[1]} ${line.trim()}`;
      } else {
        if (open?.kind !== "rows" || open.indent !== indent) {
          close();
          open = { kind: "rows", rows: [], indent };
        }
        const [name, description] = rowOf(line.trim());
        open.rows.push([name, description]);
      }
    } else if (
      line.endsWith(":") &&
      (previous === "" || offset === 0) &&
      (next === "" || indentOf(next) > 0)
    ) {
      close();
      blocks.push(heading(line));
    } else if (open?.kind === "text") {
      open.lines.push(line);
    } else {
      close();
      open = { kind: "text", lines: [line] };
    }
  }
  close();
  return blocks;
}

/** A word longer than `room` (a list of choices, `a|b|c`) cut after its `|`s into pieces that fit, where it can be. */
function pieces(word: string, room: number): string[] {
  if (word.length <= room || !word.includes("|")) return [word];
  const parts = word.split(/(?<=\|)/u);
  const cut: string[] = [];
  for (const part of parts) {
    const last = cut.at(-1);
    if (last !== undefined && last.length + part.length <= room) cut[cut.length - 1] = last + part;
    else cut.push(part);
  }
  return cut;
}

/** Words wrapped to `width` columns, the first line after `first` spaces and the others after `rest`. */
function wrap(words: readonly string[], width: number, first: number, rest: number): string[] {
  const lines: string[][] = [];
  let line: string[] = [];
  let used = first;
  for (const word of words.flatMap((each) => pieces(each, width - rest))) {
    const length = word.length;
    if (line.length > 0 && used + 1 + length > width) {
      lines.push(line);
      line = [];
      used = rest;
    }
    used += (line.length > 0 ? 1 : 0) + length;
    line.push(word);
  }
  if (line.length > 0) lines.push(line);
  return lines.map((words, index) => `${" ".repeat(index === 0 ? first : rest)}${words.join(" ")}`);
}

const quotes = (word: string): number => word.split("'").length - 1;

/** The words of a text; a quoted flag value (`--source='- item'`) stays one word, so a wrap never splits it. */
function wordsOf(value: string): string[] {
  const words: string[] = [];
  for (const word of value.split(/\s+/u).filter((each) => each !== "")) {
    const last = words.at(-1);
    if (last !== undefined && last.includes("='") && quotes(last) % 2 === 1)
      words[words.length - 1] = `${last} ${word}`;
    else words.push(word);
  }
  return words;
}

/**
 * A command line's words styled: a command, a flag, a value or a variable in the accent colour, a placeholder
 * (`<cell>`, or a word in brackets: `[path]`) dim, the punctuation as it is.
 */
function styleName(value: string, styles: Styles): string {
  let depth = 0;
  return value.replace(
    /(<[^>]*>(?:\.\.\.)?)|(--?[A-Za-z][\w-]*(?:=\S*)?)|([\w@][\w.@/*+-]*(?:\.\.\.)?)|(\[)|(\])/gu,
    (match: string, placeholder?: string, flag?: string, word?: string, open?: string) => {
      if (placeholder !== undefined) return styles.dim(match);
      if (flag !== undefined) return styles.accent(match);
      if (word !== undefined) return depth > 0 ? styles.dim(match) : styles.accent(match);
      depth += open !== undefined ? 1 : -1;
      return match;
    },
  );
}

type Layout = { readonly width: number; readonly styles: Styles };

/** The widest name a rows block pads to: past it, a name stands alone and its text starts on the next line. */
const nameCap = (width: number): number => Math.max(12, Math.floor(width * 0.4));

function rowLines(block: Extract<Block, { kind: "rows" }>, { width, styles }: Layout): string[] {
  const indent = block.indent ?? 2;
  const cap = nameCap(width);
  const widest = Math.max(
    0,
    ...block.rows
      .filter(([name, description]) => description !== "" && name.length <= cap)
      .map(([name]) => name.length),
  );
  const nameWidth = Math.max(block.pad ?? 0, widest);
  // too narrow a column for the text: every text goes under its name instead
  const column = width - (indent + nameWidth + 3) >= 24 ? indent + nameWidth + 3 : indent + 4;
  return block.rows.flatMap(([name, description]) => {
    const head = `${" ".repeat(indent)}${styleName(name, styles)}`;
    if (description === "") return [head];
    const words = wordsOf(description);
    const inline = name.length <= nameWidth && column > indent + nameWidth;
    if (!inline) return [head, ...wrap(words, width, column, column)];
    const [first = "", ...more] = wrap(words, width, column, column);
    const gap = " ".repeat(column - indent - name.length);
    return [`${head}${gap}${first.trimStart()}`, ...more];
  });
}

function blockLines(block: Block, layout: Layout): string[] {
  const { width, styles } = layout;
  switch (block.kind) {
    case "blank":
      return [""];
    case "heading":
      return [styles.strong(block.text)];
    case "text":
      return wrap(wordsOf(block.text), width, block.indent ?? 0, block.indent ?? 0);
    case "note":
      return wrap(wordsOf(block.text), width, block.indent ?? 0, block.indent ?? 0).map(styles.dim);
    case "names": {
      const indent = block.indent ?? 2;
      const listed = block.names.map((name, index) =>
        index === block.names.length - 1 ? name : `${name},`,
      );
      return wrap(listed, width, indent, indent).map((line) => styleName(line, styles));
    }
    case "rows":
      return rowLines(block, layout);
  }
}

export type HelpOptions = { readonly width: number; readonly colour: boolean };

/** The page as text: a blank line before each heading, never two in a row, one newline at the end. */
export function renderHelp(page: HelpPage, options: HelpOptions): string {
  const blocks = typeof page === "string" ? parseHelp(page) : page;
  const layout = { width: options.width, styles: stylesOf(options.colour) };
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.kind === "heading" && lines.length > 0 && lines.at(-1) !== "") lines.push("");
    for (const line of blockLines(block, layout)) {
      if (line === "" && (lines.length === 0 || lines.at(-1) === "")) continue;
      lines.push(line.trimEnd());
    }
  }
  while (lines.at(-1) === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

/** The width help wraps to: the terminal's, at most 120 columns; 80 when the stream is not a terminal. */
function helpWidth(stream: Writable): number {
  const columns: unknown = Reflect.get(stream, "columns");
  return typeof columns === "number" && columns > 0 ? Math.min(columns, 120) : 80;
}

/** Writes the page to stdout or stderr, laid out for that stream and coloured when it takes colour. */
export function writeHelp(io: Io, to: "stdout" | "stderr", page: HelpPage): Promise<void> {
  const stream = to === "stdout" ? io.stdout : io.stderr;
  return write(stream, renderHelp(page, { width: helpWidth(stream), colour: colourOn(io, to) }));
}
