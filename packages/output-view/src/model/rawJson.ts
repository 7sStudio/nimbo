// Bounded, iterative pretty-printed JSON formatter for the Raw view: stops as soon as `limit` characters are
// emitted so multi-megabyte values open instantly, never overflows the call stack on deeply nested values, and
// avoids splitting UTF-16 surrogate pairs at the cut boundary.
import { unescapeKey } from "@jsnb/core";

import { leafText } from "./leaf.js";
import { formatPath } from "./path.js";
import type { WireKind } from "./wire.js";
import {
  fieldKeys,
  isJsonObject,
  kindOf,
  mapEntries,
  refTarget,
  resolve,
  setValues,
  textField,
} from "./wire.js";

/** Default character limit matching the Raw view's 256 KB cutoff. */
export const defaultRawLimit = 256 * 1024;

const inlineBudget = 1_000_000;

export type BoundedJson = {
  readonly text: string;
  readonly truncated: boolean;
};

/**
 * Slices `text` to at most `limit` UTF-16 code units without splitting a surrogate pair at the boundary.
 */
export function sliceUtf16(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 0) return "";
  const last = text.charCodeAt(limit - 1);
  const next = text.charCodeAt(limit);
  const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return text.slice(0, splitsPair ? limit - 1 : limit);
}

const indentOf = (depth: number): string => "  ".repeat(depth);

const isOmittedField = (node: unknown): boolean => {
  const kind = kindOf(node);
  return kind === "undefined" || kind === "function";
};

function boundedString(text: string, remaining: number): string {
  if (text.length <= remaining) return JSON.stringify(text);
  return JSON.stringify(sliceUtf16(text, Math.max(1, remaining)));
}

function leafJson(node: unknown, kind: WireKind, depth: number, remaining: number): string {
  switch (kind) {
    case "string":
      return typeof node === "string" ? boundedString(node, remaining) : '""';
    case "number":
      return typeof node === "number" && Number.isFinite(node) ? JSON.stringify(node) : "null";
    case "boolean":
      return node === true ? "true" : "false";
    case "null":
    case "undefined":
    case "function":
      return "null";
    case "special":
      return textField(node, "value") === "-0" ? "0" : "null";
    case "bigint":
      return boundedString(textField(node, "value") ?? "0", remaining);
    case "date": {
      const iso = textField(node, "iso");
      return iso === undefined ? "null" : boundedString(iso, remaining);
    }
    case "regexp":
      return boundedString(leafText(node, "regexp"), remaining);
    case "bytes":
      return boundedString(textField(node, "base64") ?? "", remaining);
    case "truncated":
      return '"[truncated]"';
    case "error": {
      const inner = indentOf(depth + 1);
      const outer = indentOf(depth);
      const name = boundedString(textField(node, "name") ?? "Error", remaining);
      const message = boundedString(textField(node, "message") ?? "", remaining);
      return `{\n${inner}"name": ${name},\n${inner}"message": ${message}\n${outer}}`;
    }
    default:
      return "null";
  }
}

type FieldEntry = { readonly label: string; readonly node: unknown };

type Frame =
  | { readonly tag: "value"; readonly node: unknown; readonly depth: number }
  | {
      readonly tag: "array";
      readonly list: readonly unknown[];
      index: number;
      readonly depth: number;
      readonly obj: object;
    }
  | {
      readonly tag: "object";
      readonly entries: readonly FieldEntry[];
      index: number;
      readonly depth: number;
      readonly obj: object;
    }
  | {
      readonly tag: "pairs";
      readonly pairs: readonly (readonly unknown[])[];
      index: number;
      readonly depth: number;
      readonly obj: object;
    }
  | { readonly tag: "text"; readonly value: string };

function objectEntries(node: unknown, kind: WireKind): FieldEntry[] {
  const out: FieldEntry[] = [];
  for (const key of fieldKeys(node, kind)) {
    const val = isJsonObject(node) ? node[key] : undefined;
    if (!isOmittedField(val)) out.push({ label: unescapeKey(key), node: val });
  }
  return out;
}

function simpleMapEntries(pairs: readonly (readonly unknown[])[]): FieldEntry[] {
  // Mirror toPlain's object assignment so duplicate stringified keys and integer-key order match JSON.stringify.
  const ordered: Record<string, unknown> = {};
  for (const [key, value] of pairs) {
    if (!isOmittedField(value)) {
      Object.defineProperty(ordered, String(key), {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return Object.keys(ordered).map((label) => ({ label, node: ordered[label] }));
}

/**
 * Pretty-prints a wire-form value as 2-space indented JSON, stopping once `limit` characters are produced.
 * Matches `toJSON(json, root)` byte-for-byte whenever the full output fits within `limit`.
 */
export function toBoundedJSON(
  json: unknown,
  root: unknown = json,
  limit = defaultRawLimit,
  budget = inlineBudget,
): BoundedJson {
  const chunks: string[] = [];
  const state = { length: 0, truncated: false, nodes: 0 };
  const active = new Set<object>();

  const emit = (chunk: string): boolean => {
    chunks.push(chunk);
    state.length += chunk.length;
    if (state.length > limit) {
      state.truncated = true;
      return false;
    }
    return true;
  };

  const stack: Frame[] = [{ tag: "value", node: json, depth: 0 }];

  while (stack.length > 0 && !state.truncated) {
    const frame = stack.pop();
    if (frame === undefined) break;

    if (frame.tag === "text") {
      emit(frame.value);
      continue;
    }

    if (frame.tag === "array") {
      if (frame.index >= frame.list.length) {
        active.delete(frame.obj);
        emit(`\n${indentOf(frame.depth)}]`);
        continue;
      }
      const idx = frame.index;
      frame.index = idx + 1;
      stack.push(frame);
      stack.push({ tag: "value", node: frame.list[idx], depth: frame.depth + 1 });
      emit(idx === 0 ? indentOf(frame.depth + 1) : `,\n${indentOf(frame.depth + 1)}`);
      continue;
    }

    if (frame.tag === "object") {
      if (frame.index >= frame.entries.length) {
        active.delete(frame.obj);
        emit(`\n${indentOf(frame.depth)}}`);
        continue;
      }
      const entry = frame.entries[frame.index];
      const idx = frame.index;
      frame.index = idx + 1;
      stack.push(frame);
      if (entry === undefined) continue;
      stack.push({ tag: "value", node: entry.node, depth: frame.depth + 1 });
      const prefix = idx === 0 ? indentOf(frame.depth + 1) : `,\n${indentOf(frame.depth + 1)}`;
      emit(`${prefix}${boundedString(entry.label, limit - state.length + 1)}: `);
      continue;
    }

    if (frame.tag === "pairs") {
      if (frame.index >= frame.pairs.length) {
        active.delete(frame.obj);
        emit(`\n${indentOf(frame.depth)}]`);
        continue;
      }
      const pair = frame.pairs[frame.index] ?? [];
      const idx = frame.index;
      frame.index = idx + 1;
      stack.push(frame);
      const inner = indentOf(frame.depth + 2);
      const outer = indentOf(frame.depth + 1);
      stack.push({ tag: "text", value: `\n${outer}]` });
      stack.push({ tag: "value", node: pair[1], depth: frame.depth + 2 });
      stack.push({ tag: "text", value: `,\n${inner}` });
      stack.push({ tag: "value", node: pair[0], depth: frame.depth + 2 });
      emit(`${idx === 0 ? outer : `,\n${outer}`}[\n${inner}`);
      continue;
    }

    state.nodes += 1;
    const node = frame.node;
    const kind = kindOf(node);

    if (kind === "ref") {
      const target = refTarget(node) ?? [];
      const found = resolve(root, target)?.node;
      const isCycle = typeof found === "object" && found !== null && active.has(found);
      if (found === undefined || isCycle || state.nodes > budget) {
        emit(
          boundedString(
            `[${isCycle ? "Circular" : "Ref"} → ${formatPath(target)}]`,
            limit - state.length + 1,
          ),
        );
      } else {
        stack.push({ tag: "value", node: found, depth: frame.depth });
      }
      continue;
    }

    if (typeof node !== "object" || node === null) {
      emit(leafJson(node, kind, frame.depth, limit - state.length + 1));
      continue;
    }

    if (kind === "array" || kind === "set") {
      const list = kind === "array" ? (Array.isArray(node) ? node : []) : setValues(node);
      if (list.length === 0) {
        emit("[]");
        continue;
      }
      active.add(node);
      if (emit("[\n")) {
        stack.push({ tag: "array", list, index: 0, depth: frame.depth, obj: node });
      }
      continue;
    }

    if (kind === "map") {
      const pairs = mapEntries(node).map((entry): readonly unknown[] =>
        Array.isArray(entry) ? entry : [],
      );
      const simple = pairs.every(([key]) => typeof key === "string" || typeof key === "number");
      if (simple) {
        const entries = simpleMapEntries(pairs);
        if (entries.length === 0) {
          emit("{}");
          continue;
        }
        active.add(node);
        if (emit("{\n")) {
          stack.push({ tag: "object", entries, index: 0, depth: frame.depth, obj: node });
        }
      } else {
        if (pairs.length === 0) {
          emit("[]");
          continue;
        }
        active.add(node);
        if (emit("[\n")) {
          stack.push({ tag: "pairs", pairs, index: 0, depth: frame.depth, obj: node });
        }
      }
      continue;
    }

    if (kind === "object" || kind === "instance") {
      const entries = objectEntries(node, kind);
      if (entries.length === 0) {
        emit("{}");
        continue;
      }
      active.add(node);
      if (emit("{\n")) {
        stack.push({ tag: "object", entries, index: 0, depth: frame.depth, obj: node });
      }
      continue;
    }

    emit(leafJson(node, kind, frame.depth, limit - state.length + 1));
  }

  if (!state.truncated) emit("\n");
  const joined = chunks.join("");
  return state.truncated
    ? { text: sliceUtf16(joined, limit), truncated: true }
    : { text: joined, truncated: false };
}
