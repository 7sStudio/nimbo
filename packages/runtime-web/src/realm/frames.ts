// Stack frames: Chromium's `error.stack` parsed, cell frames mapped to the TypeScript source,
// runtime-web's own frames dropped (from the frames and from the raw stack), package frames kept with their URL.
import type { Frame } from "@jsnb/core";
import type { TraceMap } from "@jridgewell/trace-mapping";
import {
  GREATEST_LOWER_BOUND,
  LEAST_UPPER_BOUND,
  originalPositionFor,
} from "@jridgewell/trace-mapping";

import type { CellFile, CellFiles } from "./files.js";

type RawFrame = {
  readonly url: string;
  readonly line: number;
  readonly col: number;
  readonly fn?: string;
};

/** `    at fn (url:line:col)`, `    at url:line:col`, `    at async fn (url:line:col)`. */
const v8FramePattern = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;
/** SpiderMonkey (Firefox) & JavaScriptCore (Safari): `fn@url:line:col`, `async*fn@url:line:col`, `@url:line:col`. */
const webKitFramePattern = /^\s*(?:async\*)?([^\n@]*?)@([^\s]+):(\d+):(\d+)\s*$/;
/** Native frames in Firefox/Safari (`forEach@[native code]`, `@[native code]`). */
const webKitNativeLine = /^\s*[^\n@]*@\[native code\]\s*$/;

function parseFrameLine(text: string): RawFrame | undefined {
  const v8 = v8FramePattern.exec(text);
  if (v8) {
    const [, fn, url = "", line = "", col = ""] = v8;
    if (url.includes(" ")) return undefined; // an eval without a sourceURL (`eval at …`) names no file
    return { url, line: Number(line), col: Number(col), ...(fn === undefined ? {} : { fn }) };
  }
  const wk = webKitFramePattern.exec(text);
  if (wk) {
    const [, rawFn = "", url = "", line = "", col = ""] = wk;
    const fn = rawFn.trim();
    return { url, line: Number(line), col: Number(col), ...(fn === "" ? {} : { fn }) };
  }
  return undefined;
}

function parseStack(stack: string): RawFrame[] {
  const frames: RawFrame[] = [];
  for (const text of stack.split("\n")) {
    const frame = parseFrameLine(text);
    if (frame !== undefined) frames.push(frame);
  }
  return frames;
}

const withoutQuery = (url: string): string => url.replace(/[?#].*$/, "");

/**
 * Whether a frame belongs to runtime-web's own modules, given the URL of one of them: under the parent of its
 * directory (`src/` here, the app's own root once bundled, which may be the origin root), except the daemon's `/npm/`
 * packages and workspace files, which are kept as package frames wherever the app is served from.
 */
function internalTo(moduleUrl: string): (url: string) => boolean {
  const own = new URL("..", withoutQuery(moduleUrl)).href;
  const packages = new URL("/npm/", moduleUrl).href;
  return (url) => {
    const clean = withoutQuery(url);
    return clean.startsWith(own) && !clean.startsWith(packages);
  };
}

// Read through a variable: Vite rewrites `new URL("…", import.meta.url)` into an asset URL.
const isInternal = internalTo(import.meta.url);

type Position = { readonly line: number; readonly col: number };

/** The original 1-based line and column through the run's map, or undefined when the map has nothing there. */
function original(tracer: TraceMap | undefined, frame: RawFrame): Position | undefined {
  if (tracer === undefined) return undefined;
  for (const bias of [GREATEST_LOWER_BOUND, LEAST_UPPER_BOUND] as const) {
    const hit = originalPositionFor(tracer, { line: frame.line, column: frame.col - 1, bias });
    if (hit.line !== null) return { line: hit.line, col: hit.column + 1 };
  }
  return undefined;
}

const anonymousCellFrames = new Set(["eval", "eval code", "global code", "anonymous"]);

/** A frame in a cell: mapped to the TypeScript source, or kept at its generated position when it cannot be. */
function cellFrame(file: CellFile, frame: RawFrame): Frame {
  // The cell wrapper itself shows as `eval` (V8) or `eval code`/`global code` (Safari/Firefox): no name of the user's.
  const fn = frame.fn === undefined || anonymousCellFrames.has(frame.fn) ? {} : { fn: frame.fn };
  const position = original(file.tracer(), frame) ?? { line: frame.line, col: frame.col };
  return { cell: file.cell, ...position, ...fn };
}

const fileFrame = (frame: RawFrame): Frame => ({
  file: frame.url,
  line: frame.line,
  col: frame.col,
  ...(frame.fn === undefined ? {} : { fn: frame.fn }),
});

/** The frames of a stack as ErrorInfo carries them. */
export function framesOf(stack: string, files: CellFiles): Frame[] {
  const frames: Frame[] = [];
  for (const frame of parseStack(stack)) {
    const file = files.find(frame.url);
    if (file) frames.push(cellFrame(file, frame));
    else if (!isInternal(frame.url)) frames.push(fileFrame(frame));
  }
  return frames;
}

/** The cell of the first frame in a known cell file, for an error that escaped every wrapper. */
export function cellOfStack(stack: string, files: CellFiles): string | undefined {
  for (const frame of parseStack(stack)) {
    const file = files.find(frame.url);
    if (file) return file.cell;
  }
  return undefined;
}

/** `    at …` (V8), `fn@url:line:col`, `@url:line:col`, or `fn@[native code]` (Safari/Firefox). */
const atLine = /^\s*at /u;
const isFrameLine = (text: string): boolean =>
  atLine.test(text) || webKitFramePattern.test(text) || webKitNativeLine.test(text);

/**
 * `stack` without the frames `framesOf` drops (runtime-web's own modules, frames with no location), as Jupyter hides
 * IPython's: the cells' frames and the packages' stay, and every line that is no frame (the message, a cause).
 */
export function userStackOf(stack: string, files: CellFiles): string {
  return stack
    .split("\n")
    .filter((text) => {
      if (!isFrameLine(text)) return true;
      const frame = parseFrameLine(text);
      return frame !== undefined && (files.find(frame.url) !== undefined || !isInternal(frame.url));
    })
    .join("\n");
}
