// The recursive encoder behind encode and encodeStrict: one walk over a value with a mode, budgets and refs.
import { bytesOf, toBase64 } from "./bytes.js";
import type { Path } from "./form.js";
import {
  bigintMarker,
  bytesMarker,
  dateMarker,
  errorMarker,
  escapeKey,
  functionMarker,
  numberMarker,
  refMarker,
  regexpMarker,
  truncatedMarker,
  undefinedMarker,
} from "./form.js";
import type { Kind } from "./special.js";
import { className, kindOf } from "./special.js";

type Failure = { readonly path: Path; readonly type: string; readonly bytes?: number };

export type WalkOptions = {
  readonly strict: boolean;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxBytes: number;
  readonly bytesLimit: number;
  readonly redact: (text: string) => string;
  readonly hasRedactor?: boolean;
  /** Where a string cut at `end` may end instead, so the cut splits no secret. */
  readonly safeEnd: (text: string, end: number) => number;
};

type State = {
  readonly options: WalkOptions;
  readonly seen: Map<object, Path>;
  nodes: number;
  bytes: number;
  truncated: boolean;
  exhausted: boolean;
  failure: Failure | undefined;
};

type Cursor = { readonly path: Path; readonly depth: number };

const nodeCost = 8;

/** Walks `value` and returns its wire form; the state carries the budget flags and a strict-mode failure. */
export function walk(value: unknown, options: WalkOptions): { json: unknown; state: State } {
  const state: State = {
    options,
    seen: new Map(),
    nodes: 0,
    bytes: 0,
    truncated: false,
    exhausted: false,
    failure: undefined,
  };
  return { json: visit(value, { path: [], depth: 0 }, state), state };
}

/** The first value that cannot cross; `bytes` when it is bytes over the limit (plain data, only too large). */
const fail = (state: State, path: Path, type: string, bytes?: number): typeof undefinedMarker => {
  state.failure ??= bytes === undefined ? { path, type } : { path, type, bytes };
  return undefinedMarker;
};

const overBudget = (state: State): boolean =>
  !state.options.strict &&
  (state.nodes >= state.options.maxNodes || state.bytes > state.options.maxBytes);

const encoder = new TextEncoder();
const fatalDecoder = new TextDecoder("utf-8", { fatal: true });
const bytesLookahead = 16_384;
/** Captured when the module loads: user code that replaces JSON.stringify cannot break the encoder. */
const stringify = JSON.stringify.bind(JSON);

/** The UTF-8 bytes a string occupies once JSON-escaped, without its quotes. */
const jsonBytes = (value: string): number => encoder.encode(stringify(value)).length - 2;

/** The escaped UTF-8 bytes of a control character: the short escapes cost 2, the rest `\\u00XX`. */
const controlCost = (point: number): number =>
  point === 8 || point === 9 || point === 10 || point === 12 || point === 13 ? 2 : 6;

/** The escaped UTF-8 bytes one code point costs inside a JSON string (a lone surrogate is escaped). */
function escapedCost(point: number): number {
  if (point === 0x22 || point === 0x5c) return 2;
  if (point < 0x20) return controlCost(point);
  if (point < 0x80) return 1;
  if (point < 0x800) return 2;
  if (point >= 0xd800 && point <= 0xdfff) return 6;
  return point < 0x10000 ? 3 : 4;
}

/** The longest prefix of `value`, cut between code points, that fits `budget` escaped bytes. */
function fit(value: string, budget: number): string {
  let used = 0;
  let end = 0;
  for (const char of value) {
    const cost = escapedCost(char.codePointAt(0) ?? 0);
    if (used + cost > budget) break;
    used += cost;
    end += char.length;
  }
  return value.slice(0, end);
}

/** A string (value, key or error message) charged to the byte budget in JSON-escaped UTF-8 bytes; one that
 * does not fit is cut to what is left and ends the walk, so the form never exceeds `maxBytes`. */
const text = (value: string, state: State): string => {
  const redacted = state.options.redact(value);
  const size = jsonBytes(redacted);
  const remaining = state.options.maxBytes - state.bytes - 2;
  if (state.options.strict || size <= remaining) {
    state.bytes += size + 2;
    return redacted;
  }
  state.bytes = state.options.maxBytes;
  state.truncated = true;
  state.exhausted = true;
  const fitted = fit(redacted, Math.max(0, remaining)).length;
  return redacted.slice(0, state.options.safeEnd(redacted, fitted));
};

function visit(value: unknown, at: Cursor, state: State): unknown {
  if (state.failure) return undefinedMarker;
  if (
    state.options.strict &&
    (state.nodes >= state.options.maxNodes || state.bytes > state.options.maxBytes)
  ) {
    return fail(state, at.path, "TooLarge");
  }
  if (overBudget(state)) {
    state.truncated = true;
    state.exhausted = true;
    return truncatedMarker;
  }
  state.nodes += 1;
  state.bytes += nodeCost;
  const kind = kindOf(value);
  switch (kind) {
    case "primitive":
      return typeof value === "string" ? text(value, state) : value;
    case "undefined":
      return undefinedMarker;
    case "symbol":
      return state.options.strict ? fail(state, at.path, "Symbol") : undefinedMarker;
    case "specialNumber":
      return typeof value === "number" ? numberMarker(value) : undefinedMarker;
    case "bigint":
      return typeof value === "bigint" ? bigintMarker(value) : undefinedMarker;
    case "function":
      if (typeof value !== "function") return undefinedMarker;
      return state.options.strict
        ? fail(state, at.path, "Function")
        : functionMarker(text(value.name, state));
    case "date":
      return value instanceof Date ? dateMarker(value) : undefinedMarker;
    case "regexp":
      return value instanceof RegExp
        ? regexpMarker(text(value.source, state), text(value.flags, state))
        : undefinedMarker;
    case "error":
      if (!(value instanceof Error)) return undefinedMarker;
      if (state.options.strict) return fail(state, at.path, className(value));
      return errorMarker(text(value.name, state), text(value.message, state));
    case "bytes":
      return typeof value === "object" && value !== null
        ? bytes(value, at, state)
        : undefinedMarker;
    default:
      return typeof value === "object" && value !== null
        ? reference(value, kind, at, state)
        : undefinedMarker;
  }
}

const isCont = (b: number | undefined): boolean => b !== undefined && (b & 0xc0) === 0x80;

/** Byte length (1..4) of a valid RFC 3629 UTF-8 code point starting at `at`, or 0 when invalid/incomplete. */
function utf8SeqLen(buf: Uint8Array, at: number): number {
  const b0 = buf[at];
  if (b0 === undefined) return 0;
  if (b0 < 0x80) return 1;
  if (b0 >= 0xc2 && b0 <= 0xdf) return isCont(buf[at + 1]) ? 2 : 0;
  if (b0 === 0xe0) {
    const b1 = buf[at + 1];
    return b1 !== undefined && b1 >= 0xa0 && b1 <= 0xbf && isCont(buf[at + 2]) ? 3 : 0;
  }
  if ((b0 >= 0xe1 && b0 <= 0xec) || (b0 >= 0xee && b0 <= 0xef)) {
    return isCont(buf[at + 1]) && isCont(buf[at + 2]) ? 3 : 0;
  }
  if (b0 === 0xed) {
    const b1 = buf[at + 1];
    return b1 !== undefined && b1 >= 0x80 && b1 <= 0x9f && isCont(buf[at + 2]) ? 3 : 0;
  }
  if (b0 === 0xf0) {
    const b1 = buf[at + 1];
    return b1 !== undefined &&
      b1 >= 0x90 &&
      b1 <= 0xbf &&
      isCont(buf[at + 2]) &&
      isCont(buf[at + 3])
      ? 4
      : 0;
  }
  if (b0 >= 0xf1 && b0 <= 0xf3) {
    return isCont(buf[at + 1]) && isCont(buf[at + 2]) && isCont(buf[at + 3]) ? 4 : 0;
  }
  if (b0 === 0xf4) {
    const b1 = buf[at + 1];
    return b1 !== undefined &&
      b1 >= 0x80 &&
      b1 <= 0x8f &&
      isCont(buf[at + 2]) &&
      isCont(buf[at + 3])
      ? 4
      : 0;
  }
  return 0;
}

function commonPrefixLength(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return i;
  }
  return len;
}

function utf8Cost(point: number): number {
  if (point < 0x80) return 1;
  if (point < 0x800) return 2;
  return point < 0x10000 ? 3 : 4;
}

function capRedactedUtf8(
  redactedText: string,
  maxBytes: number,
  safeEnd: (value: string, end: number) => number,
): Uint8Array {
  let used = 0;
  let end = 0;
  for (const char of redactedText) {
    const cost = utf8Cost(char.codePointAt(0) ?? 0);
    if (used + cost > maxBytes) break;
    used += cost;
    end += char.length;
  }
  return encoder.encode(redactedText.slice(0, safeEnd(redactedText, end)));
}

function redactBytes(
  view: Uint8Array,
  limit: number,
  redact: (value: string) => string,
  safeEnd: (value: string, end: number) => number,
): { readonly slice: Uint8Array; readonly redacted: boolean } {
  if (limit <= 0 || view.length === 0) return { slice: view.subarray(0, 0), redacted: false };
  let windowEnd = Math.min(view.length, limit + bytesLookahead);
  if (windowEnd < view.length) {
    for (let back = 1; back <= 3 && back <= windowEnd; back += 1) {
      if (utf8SeqLen(view, windowEnd - back) > back) {
        windowEnd -= back;
        break;
      }
    }
  }
  const window = view.subarray(0, windowEnd);
  let wholeText: string | undefined;
  try {
    wholeText = fatalDecoder.decode(window);
  } catch {
    wholeText = undefined;
  }
  if (wholeText !== undefined) {
    const redactedText = redact(wholeText);
    if (redactedText === wholeText) {
      return { slice: view.subarray(0, Math.min(view.length, limit)), redacted: false };
    }
    const redactedBytes = encoder.encode(redactedText);
    if (windowEnd > limit && commonPrefixLength(window, redactedBytes) >= limit) {
      return { slice: view.subarray(0, limit), redacted: false };
    }
    const capped =
      redactedBytes.length <= limit ? redactedBytes : capRedactedUtf8(redactedText, limit, safeEnd);
    return { slice: capped, redacted: true };
  }

  // Mixed or binary buffer: redact valid UTF-8 runs independently and preserve non-UTF-8 bytes verbatim.
  const parts: Uint8Array[] = [];
  let changedBeforeLimit = false;
  let pos = 0;
  while (pos < window.length) {
    const seq = utf8SeqLen(window, pos);
    if (seq === 0) {
      const start = pos;
      pos += 1;
      while (pos < window.length && utf8SeqLen(window, pos) === 0) pos += 1;
      parts.push(window.subarray(start, pos));
      continue;
    }
    const start = pos;
    pos += seq;
    while (pos < window.length) {
      const next = utf8SeqLen(window, pos);
      if (next === 0) break;
      pos += next;
    }
    const run = window.subarray(start, pos);
    const decoded = fatalDecoder.decode(run);
    const redactedText = redact(decoded);
    if (redactedText === decoded) {
      parts.push(run);
    } else {
      const encoded = encoder.encode(redactedText);
      if (start + commonPrefixLength(run, encoded) < limit) changedBeforeLimit = true;
      parts.push(encoded);
    }
  }
  if (!changedBeforeLimit) {
    return { slice: view.subarray(0, Math.min(view.length, limit)), redacted: false };
  }
  const total = Math.min(
    limit,
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    if (offset >= total) break;
    const take = Math.min(part.length, total - offset);
    merged.set(part.subarray(0, take), offset);
    offset += take;
  }
  return { slice: merged, redacted: true };
}

function elementSizeOf(value: object): number {
  if (!ArrayBuffer.isView(value) || value instanceof DataView) return 1;
  const bpe: unknown = Reflect.get(value, "BYTES_PER_ELEMENT");
  return typeof bpe === "number" && Number.isInteger(bpe) && bpe > 1 ? bpe : 1;
}

function bytes(value: object, at: Cursor, state: State): unknown {
  const view = bytesOf(value);
  if (!view) return undefinedMarker;
  if (state.options.strict && view.length > state.options.bytesLimit) {
    return fail(state, at.path, className(value), view.length); // the value's own class: Buffer, Float64Array
  }
  let slice = view.subarray(0, state.options.bytesLimit);
  let wasRedacted = false;
  if (state.options.hasRedactor === true && view.length > 0) {
    const outcome = redactBytes(
      view,
      state.options.bytesLimit,
      state.options.redact,
      state.options.safeEnd,
    );
    slice = outcome.slice;
    wasRedacted = outcome.redacted;
  }
  if (wasRedacted) {
    const elementBytes = elementSizeOf(value);
    if (elementBytes > 1 && slice.length % elementBytes !== 0) {
      const aligned = new Uint8Array(Math.ceil(slice.length / elementBytes) * elementBytes);
      aligned.set(slice);
      slice = aligned;
    }
  }
  const base64 = toBase64(slice);
  state.bytes += base64.length;
  const name = className(value);
  const kept = state.options.strict && name !== "Uint8Array" && name !== "Buffer";
  return bytesMarker(wasRedacted ? slice.length : view.length, base64, kept ? name : undefined);
}

/** Containers: a repeated object becomes a ref, a too-deep one a truncated marker, the rest is walked. */
function reference(value: object, kind: Kind, at: Cursor, state: State): unknown {
  const first = state.seen.get(value);
  if (first) return refMarker(first);
  if (at.depth >= state.options.maxDepth) {
    if (state.options.strict) return fail(state, at.path, "TooDeep");
    state.truncated = true;
    return truncatedMarker;
  }
  state.seen.set(value, at.path);
  if (kind === "instance" && state.options.strict) return fail(state, at.path, className(value));
  const inner = { path: at.path, depth: at.depth + 1 };
  if (Array.isArray(value)) return list(value, inner, state);
  if (value instanceof Map) return entries(value, inner, state);
  if (value instanceof Set) {
    return {
      $type: "set",
      values: list([...value], { ...inner, path: [...at.path, "values"] }, state),
    };
  }
  return fields(
    value,
    kind === "instance" ? { $class: text(className(value), state) } : {},
    inner,
    state,
  );
}

function fields(value: object, out: Record<string, unknown>, at: Cursor, state: State): unknown {
  for (const key of Object.keys(value)) {
    const field: unknown = Reflect.get(value, key);
    if (typeof field === "symbol" && !state.options.strict) continue;
    const written = escapeKey(text(key, state));
    out[written] = visit(field, { ...at, path: [...at.path, written] }, state);
    if (state.exhausted) break;
  }
  return out;
}

function list(items: readonly unknown[], at: Cursor, state: State): unknown[] {
  const out: unknown[] = [];
  for (const [index, item] of items.entries()) {
    out.push(visit(item, { ...at, path: [...at.path, index] }, state));
    if (state.exhausted) break;
  }
  return out;
}

function entries(map: Map<unknown, unknown>, at: Cursor, state: State): unknown {
  const out: unknown[][] = [];
  for (const [index, [key, item]] of [...map].entries()) {
    const entry = [...at.path, "entries", index];
    const pair = [
      visit(key, { ...at, path: [...entry, 0] }, state),
      visit(item, { ...at, path: [...entry, 1] }, state),
    ];
    out.push(pair);
    if (state.exhausted) break;
  }
  return { $type: "map", entries: out };
}
