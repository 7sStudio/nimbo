// Lightweight plain JavaScript expression transform engine for querying JSON outputs (`$`).
// Supports expressions over `$` (e.g. `$.filter(r => r.amount > 100)` or `$.map(r => r.name)`),
// with zero external dependencies and blocked access to dangerous ambient globals.
import type { CompiledTransform, TransformEngine } from "../engine.ts";
import { maxQueryLength } from "../engine.ts";
import type { Result } from "../errors.ts";
import { fail, ok } from "../errors.ts";

const blockedGlobals = [
  "globalThis",
  "window",
  "self",
  "document",
  "process",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "Function",
  "importScripts",
  "require",
] as const;

const disallowedCall = /\b(?:eval|Function)\s*\(/u;

type Evaluator = ($: unknown, ...shadowed: undefined[]) => unknown;

function compileExpression(query: string): Result<Evaluator> {
  const trimmed = query.trim();
  if (trimmed === "") return fail("syntax", "expression is empty");
  if (trimmed.length > maxQueryLength) {
    return fail("syntax", `expression exceeds ${String(maxQueryLength)} characters`);
  }
  if (disallowedCall.test(trimmed)) {
    return fail("syntax", "dynamic code evaluation is not allowed in query expressions");
  }
  try {
    // Shadow ambient globals as undefined parameters so expressions operate strictly on `$` and JS builtins.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- intentional JS expression query engine
    const raw: unknown = new Function("$", ...blockedGlobals, `"use strict"; return (${trimmed});`);
    if (typeof raw !== "function") return fail("syntax", "expression did not compile");
    const evaluator: Evaluator = (value) => Reflect.apply(raw, undefined, [value]);
    return ok(evaluator);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail("syntax", message);
  }
}

/** A synchronous, zero-dependency JavaScript expression TransformEngine (`id: "js"`). */
export function createJsExprEngine(): TransformEngine {
  return {
    id: "js",
    mode: "transform",
    load: () => Promise.resolve(),
    dispose: () => Promise.resolve(),
    compile: (query): Result<CompiledTransform> => {
      const compiled = compileExpression(query);
      if (!compiled.ok) return compiled;
      const run = compiled.value;
      return ok({
        query,
        transform: (json, options) => {
          if (options?.signal?.aborted === true) {
            return Promise.resolve(fail("aborted", "query cancelled"));
          }
          try {
            const value = run(json);
            const count = Array.isArray(value) ? value.length : value === undefined ? 0 : 1;
            return Promise.resolve(ok({ value, count }));
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return Promise.resolve(fail("runtime", message));
          }
        },
      });
    },
  };
}
