// The wire form as plain JSON, for "copy as JSON", JSON, NDJSON and CSV exports: what JSON.stringify of the live value
// would say, plus readable text for what JSON cannot hold (dates as ISO, bigints as digits, cycles as a note).
// Runs iteratively with an explicit stack so deeply nested values never overflow the call stack.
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

/** Refs are inlined (a repeated object appears in full each time) up to this many nodes, then left as a note. */
const inlineBudget = 1_000_000;

/** Sets an own enumerable key, `__proto__` included (an assignment would change the prototype instead). */
const setOwn = (out: Record<string, unknown>, key: string, value: unknown): void => {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
};

const specials: Readonly<Record<string, number | null>> = { "-0": 0 };

const leaves: Partial<Record<WireKind, (node: unknown) => unknown>> = {
  undefined: () => undefined,
  special: (node) => specials[textField(node, "value") ?? ""] ?? null,
  bigint: (node) => textField(node, "value") ?? "0",
  date: (node) => textField(node, "iso") ?? null,
  regexp: (node) => leafText(node, "regexp"),
  function: () => undefined,
  error: (node) => ({
    name: textField(node, "name") ?? "Error",
    message: textField(node, "message") ?? "",
  }),
  bytes: (node) => textField(node, "base64") ?? "",
  truncated: () => "[truncated]",
};

type Frame =
  | { readonly tag: "node"; readonly node: unknown; readonly assign: (value: unknown) => void }
  | { readonly tag: "leave"; readonly obj: object };

function pushArray(
  stack: Frame[],
  list: readonly unknown[],
  assign: (value: unknown) => void,
): void {
  const out = Array.from<unknown>({ length: list.length }).fill(null);
  assign(out);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    stack.push({
      tag: "node",
      node: list[i],
      assign: (value) => {
        out[i] = value ?? null;
      },
    });
  }
}

function pushMap(stack: Frame[], node: unknown, assign: (value: unknown) => void): void {
  const pairs = mapEntries(node).map((entry): readonly unknown[] =>
    Array.isArray(entry) ? entry : [],
  );
  const simple = pairs.every(([key]) => typeof key === "string" || typeof key === "number");
  if (!simple) {
    const out: [unknown, unknown][] = pairs.map(() => [null, null]);
    assign(out);
    for (let i = pairs.length - 1; i >= 0; i -= 1) {
      const pair = pairs[i] ?? [];
      const target = out[i];
      if (target === undefined) continue;
      stack.push({
        tag: "node",
        node: pair[1],
        assign: (value) => {
          target[1] = value ?? null;
        },
      });
      stack.push({
        tag: "node",
        node: pair[0],
        assign: (value) => {
          target[0] = value ?? null;
        },
      });
    }
    return;
  }
  const out: Record<string, unknown> = {};
  assign(out);
  for (let i = pairs.length - 1; i >= 0; i -= 1) {
    const pair = pairs[i] ?? [];
    const key = String(pair[0]);
    stack.push({
      tag: "node",
      node: pair[1],
      assign: (value) => {
        if (value !== undefined) setOwn(out, key, value);
      },
    });
  }
}

function pushFields(
  stack: Frame[],
  node: unknown,
  kind: WireKind,
  assign: (value: unknown) => void,
): void {
  const out: Record<string, unknown> = {};
  assign(out);
  const keys = fieldKeys(node, kind);
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const key = keys[i];
    if (key === undefined) continue;
    const label = unescapeKey(key);
    stack.push({
      tag: "node",
      node: isJsonObject(node) ? node[key] : undefined,
      assign: (value) => {
        if (value !== undefined) setOwn(out, label, value);
      },
    });
  }
}

/**
 * The plain JSON of a wire-form node; `root` resolves refs (default: the node itself). Undefined for `undefined`. A
 * repeated object is written in full each time until `budget` nodes have been written, then as a note.
 */
export function toPlain(json: unknown, root: unknown = json, budget = inlineBudget): unknown {
  let result: unknown;
  let nodes = 0;
  const active = new Set<object>();
  const stack: Frame[] = [
    {
      tag: "node",
      node: json,
      assign: (value) => {
        result = value;
      },
    },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    if (frame.tag === "leave") {
      active.delete(frame.obj);
      continue;
    }

    nodes += 1;
    const { node, assign } = frame;
    const kind = kindOf(node);
    if (kind === "ref") {
      const target = refTarget(node) ?? [];
      const found = resolve(root, target)?.node;
      const isCycle = typeof found === "object" && found !== null && active.has(found);
      if (found === undefined || isCycle || nodes > budget) {
        assign(`[${isCycle ? "Circular" : "Ref"} → ${formatPath(target)}]`);
      } else {
        stack.push({ tag: "node", node: found, assign });
      }
      continue;
    }

    const leaf = leaves[kind];
    if (leaf) {
      assign(leaf(node));
      continue;
    }
    if (typeof node !== "object" || node === null) {
      assign(node);
      continue;
    }

    active.add(node);
    stack.push({ tag: "leave", obj: node });
    if (kind === "array") {
      pushArray(stack, Array.isArray(node) ? node : [], assign);
    } else if (kind === "set") {
      pushArray(stack, setValues(node), assign);
    } else if (kind === "map") {
      pushMap(stack, node, assign);
    } else {
      pushFields(stack, node, kind, assign);
    }
  }

  return result;
}
