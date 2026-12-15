// Synchronous validation and lexical scanning for plain JavaScript query expressions (`$`).
import { maxQueryLength } from "../engine.ts";
import type { Result } from "../errors.ts";
import { fail, messageOf, ok } from "../errors.ts";

/** Globals shadowed as undefined parameters in JS query expression wrappers. */
export const blockedGlobals = [
  "globalThis",
  "window",
  "self",
  "document",
  "process",
  "require",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "WebTransport",
  "BroadcastChannel",
  "MessageChannel",
  "MessagePort",
  "Worker",
  "SharedWorker",
  "importScripts",
  "indexedDB",
  "caches",
  "Cache",
  "CacheStorage",
  "navigator",
  "location",
  "postMessage",
  "close",
  "Function",
] as const;

const disallowedIdentifiers: ReadonlySet<string> = new Set(["eval", "import", "Function"]);

const regexPrecedingKeywords: ReadonlySet<string> = new Set([
  "return",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "new",
  "case",
  "throw",
  "yield",
  "else",
  "do",
]);

const matchingOpen: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

const isIdentStart = (ch: string): boolean =>
  (ch >= "a" && ch <= "z") ||
  (ch >= "A" && ch <= "Z") ||
  ch === "_" ||
  ch === "$" ||
  ch === "\\" ||
  ch.charCodeAt(0) >= 0x80;

const isIdentPart = (ch: string): boolean => isIdentStart(ch) || (ch >= "0" && ch <= "9");

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";

const isLineTerminator = (ch: string): boolean =>
  ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";

const isWhitespace = (ch: string): boolean => ch === "\ufeff" || /\s/u.test(ch);

function decodeUnicodeEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/gu, (match, braced, fixed) => {
    const hex = typeof braced === "string" ? braced : typeof fixed === "string" ? fixed : "";
    const code = Number.parseInt(hex, 16);
    if (!Number.isFinite(code) || code > 0x10ffff) return match;
    return String.fromCodePoint(code);
  });
}

function skipQuoted(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n" || ch === "\r") return -1;
    i += 1;
  }
  return -1;
}

function skipRegex(source: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i += 1;
      while (i < source.length && /[a-z]/iu.test(source[i] ?? "")) i += 1;
      return i;
    } else if (isLineTerminator(ch ?? "")) return -1;
    i += 1;
  }
  return -1;
}

type TemplateScan =
  | { readonly done: true; readonly next: number }
  | { readonly done: false; readonly next: number }
  | { readonly error: string };

function skipTemplateChunk(source: string, start: number): TemplateScan {
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return { done: true, next: i + 1 };
    if (ch === "$" && source[i + 1] === "{") return { done: false, next: i + 2 };
    i += 1;
  }
  return { error: "unterminated template literal" };
}

/**
 * Lexical guard: rejects empty/oversized queries, unbalanced delimiters (preventing `1); ...; (1` breakouts),
 * and non-property references to `eval`, `import`, or `Function` (including unicode-escaped forms).
 */
export function scanJsExpression(query: string): Result<string> {
  const trimmed = query.trim();
  if (trimmed === "") return fail("syntax", "expression is empty");
  if (trimmed.length > maxQueryLength) {
    return fail("syntax", `expression exceeds ${String(maxQueryLength)} characters`);
  }

  const stack: ("(" | "[" | "{")[] = [];
  const templateBraceDepths: number[] = [];
  let prevDot = false;
  let regexAllowed = true;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (isWhitespace(ch)) {
      i += 1;
      continue;
    }
    // Line comment (stops at any ECMAScript LineTerminator: LF, CR, LS, PS)
    if (ch === "/" && trimmed[i + 1] === "/") {
      i += 2;
      while (i < trimmed.length && !isLineTerminator(trimmed[i] ?? "")) i += 1;
      if (i < trimmed.length) i += 1;
      continue;
    }
    // Block comment
    if (ch === "/" && trimmed[i + 1] === "*") {
      const end = trimmed.indexOf("*/", i + 2);
      if (end === -1) return fail("syntax", "unterminated block comment");
      i = end + 2;
      continue;
    }
    // String literal
    if (ch === "'" || ch === '"') {
      const next = skipQuoted(trimmed, i, ch);
      if (next < 0) return fail("syntax", "unterminated string literal");
      i = next;
      prevDot = false;
      regexAllowed = false;
      continue;
    }
    // Template literal
    if (ch === "`") {
      const chunk = skipTemplateChunk(trimmed, i + 1);
      if ("error" in chunk) return fail("syntax", chunk.error);
      i = chunk.next;
      if (chunk.done) {
        prevDot = false;
        regexAllowed = false;
      } else {
        stack.push("{");
        templateBraceDepths.push(stack.length);
        prevDot = false;
        regexAllowed = true;
      }
      continue;
    }
    // Regex literal vs division operator
    if (ch === "/" && regexAllowed) {
      const next = skipRegex(trimmed, i);
      if (next < 0) return fail("syntax", "unterminated regular expression literal");
      i = next;
      prevDot = false;
      regexAllowed = false;
      continue;
    }
    // Optional chaining `?.` (when not followed by a digit like `a?.5:1`)
    if (ch === "?" && trimmed[i + 1] === "." && !isDigit(trimmed[i + 2] ?? "")) {
      i += 2;
      prevDot = true;
      regexAllowed = false;
      continue;
    }
    // Dot property access or spread `...`
    if (ch === ".") {
      if (trimmed[i + 1] === "." && trimmed[i + 2] === ".") {
        i += 3;
        prevDot = false;
        regexAllowed = true;
      } else if (isDigit(trimmed[i + 1] ?? "")) {
        i += 1;
        while (i < trimmed.length && isIdentPart(trimmed[i] ?? "")) i += 1;
        prevDot = false;
        regexAllowed = false;
      } else {
        i += 1;
        prevDot = true;
        regexAllowed = false;
      }
      continue;
    }
    // Numeric literal
    if (isDigit(ch)) {
      i += 1;
      while (
        i < trimmed.length &&
        (isIdentPart(trimmed[i] ?? "") || trimmed[i] === "." || trimmed[i] === "_")
      ) {
        i += 1;
      }
      prevDot = false;
      regexAllowed = false;
      continue;
    }
    // Delimiters
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push(ch);
      i += 1;
      prevDot = false;
      regexAllowed = true;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const expected = matchingOpen[ch];
      const depthBeforePop = stack.length;
      const top = stack.pop();
      if (top !== expected) return fail("syntax", `unexpected '${ch}' in expression`);
      i += 1;
      if (
        ch === "}" &&
        templateBraceDepths.length > 0 &&
        templateBraceDepths[templateBraceDepths.length - 1] === depthBeforePop
      ) {
        templateBraceDepths.pop();
        const chunk = skipTemplateChunk(trimmed, i);
        if ("error" in chunk) return fail("syntax", chunk.error);
        i = chunk.next;
        if (chunk.done) {
          prevDot = false;
          regexAllowed = false;
        } else {
          stack.push("{");
          templateBraceDepths.push(stack.length);
          prevDot = false;
          regexAllowed = true;
        }
        continue;
      }
      prevDot = false;
      regexAllowed = false;
      continue;
    }
    // Identifiers & keywords
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < trimmed.length && isIdentPart(trimmed[i] ?? "")) i += 1;
      const rawIdent = trimmed.slice(start, i);
      const ident = decodeUnicodeEscapes(rawIdent);
      const wasProp = prevDot;
      if (!wasProp && disallowedIdentifiers.has(ident)) {
        return fail("syntax", "dynamic code evaluation is not allowed in query expressions");
      }
      prevDot = false;
      regexAllowed = !wasProp && regexPrecedingKeywords.has(ident);
      continue;
    }
    // Prefix/postfix ++ and -- preserve regexAllowed (postfix keeps false so `/` stays division)
    if ((ch === "+" && trimmed[i + 1] === "+") || (ch === "-" && trimmed[i + 1] === "-")) {
      i += 2;
      prevDot = false;
      continue;
    }
    // Operators and punctuation
    i += 1;
    prevDot = false;
    regexAllowed = true;
  }

  if (stack.length > 0) return fail("syntax", "unclosed delimiter in expression");
  return ok(trimmed);
}

/** Validates query expression syntax synchronously on the calling thread without executing it. */
export function validateJsExpression(query: string): Result<string> {
  const scanned = scanJsExpression(query);
  if (!scanned.ok) return scanned;
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- syntax check only; never invoked here
    new Function("$", ...blockedGlobals, `"use strict";\nreturn (\n${scanned.value}\n);`);
    return scanned;
  } catch (cause) {
    return fail("syntax", messageOf(cause));
  }
}
