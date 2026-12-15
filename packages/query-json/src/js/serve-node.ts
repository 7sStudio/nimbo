// Node worker side of the JS expression engine: evaluates expressions inside a locked-down node:vm context
// with string code generation and WebAssembly disabled, frozen safe intrinsics, and a primitive-string boundary
// so neither host objects nor VM objects ever cross realms.
import { createContext, Script } from "node:vm";

import type { TransformResult } from "../engine.ts";
import type { Result } from "../errors.ts";
import { fail, messageOf, ok } from "../errors.ts";
import type { Serve } from "../worker/protocol.ts";
import { isWorkerTask } from "../worker/protocol.ts";
import { blockedGlobals, scanJsExpression } from "./validate.ts";

const refused = (): Result<never> =>
  fail(
    "unavailable",
    "The JS worker received a task it does not run. Reload the page or restart the daemon.",
  );

const shadowParams = blockedGlobals.join(", ");

/**
 * Runs inside the fresh VM context to:
 * 1. Parse the JSON input inside the VM realm (zero host-realm objects enter the VM).
 * 2. Lock down Function / AsyncFunction / GeneratorFunction / AsyncGeneratorFunction constructors and freeze safe intrinsics.
 * 3. Evaluate the expression and serialize the outcome back to a primitive string (zero VM objects exit the VM).
 */
function buildVmSource(expression: string): string {
  return `"use strict";
(() => {
  const __parse = JSON.parse;
  const __stringify = JSON.stringify;
  const __isArray = Array.isArray;
  const __raw = globalThis.__jsonText;
  delete globalThis.__jsonText;

  let __input;
  try {
    __input = __parse(__raw);
  } catch (err) {
    return __stringify({
      ok: false,
      kind: "unavailable",
      message: "The query worker could not read the value it was sent (" + (err instanceof Error ? err.message : String(err)) + "). Reload the page or restart the daemon.",
    });
  }

  const __lockCtor = (proto) => {
    if (!proto) return;
    try {
      Object.defineProperty(proto, "constructor", {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {}
  };
  const __fnProto = Function.prototype;
  __lockCtor(__fnProto);
  __lockCtor(Object.getPrototypeOf(async function () {}));
  __lockCtor(Object.getPrototypeOf(function* () {}));
  __lockCtor(Object.getPrototypeOf(async function* () {}));

  for (const __name of ["eval", "Function"]) {
    try {
      Object.defineProperty(globalThis, __name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {}
  }

  for (const __obj of [
    __fnProto,
    Object.prototype,
    Array.prototype,
    String.prototype,
    Number.prototype,
    Boolean.prototype,
    RegExp.prototype,
    Date.prototype,
    Map.prototype,
    Set.prototype,
    Math,
    JSON,
  ]) {
    try {
      Object.freeze(__obj);
    } catch {}
  }

  const __eval = ($, ${shadowParams}) => (
${expression}
  );

  try {
    const __value = __eval(__input);
    if (__value === undefined) return __stringify({ ok: true, undef: true });
    const __count = __isArray(__value) ? __value.length : 1;
    const __encoded = __stringify(__value);
    if (__encoded === undefined) {
      return __stringify({
        ok: false,
        kind: "runtime",
        message: "Query expression returned a non-JSON value.",
      });
    }
    return __stringify({ ok: true, count: __count, json: __encoded });
  } catch (err) {
    const __msg =
      err instanceof Error
        ? String(err.message)
        : typeof err === "string"
          ? err
          : "Expression threw an error";
    return __stringify({ ok: false, kind: "runtime", message: __msg });
  }
})();`;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

function decodeVmReply(raw: unknown): Result<TransformResult> {
  if (typeof raw !== "string") {
    return fail("runtime", "Query expression produced an unreadable result.");
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) return fail("runtime", "Query expression produced an unreadable result.");
  if (parsed.ok === false) {
    const kind = parsed.kind === "unavailable" ? "unavailable" : "runtime";
    const message = typeof parsed.message === "string" ? parsed.message : "Expression failed";
    return fail(kind, message);
  }
  if (parsed.ok === true && parsed.undef === true) {
    return ok({ value: undefined, count: 0 });
  }
  if (parsed.ok === true && typeof parsed.count === "number" && typeof parsed.json === "string") {
    const value: unknown = JSON.parse(parsed.json);
    return ok({ value, count: parsed.count });
  }
  return fail("runtime", "Query expression produced an unreadable result.");
}

function evaluateInVm(query: string, jsonText: string): Result<TransformResult> {
  const scanned = scanJsExpression(query);
  if (!scanned.ok) return scanned;

  let script: Script;
  try {
    script = new Script(buildVmSource(scanned.value));
  } catch (cause) {
    return fail("syntax", messageOf(cause));
  }

  const sandbox: Record<string, unknown> = {};
  Object.setPrototypeOf(sandbox, null);
  sandbox.__jsonText = jsonText;
  const context = createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  try {
    const reply: unknown = script.runInContext(context);
    return decodeVmReply(reply);
  } catch (cause) {
    return fail("runtime", messageOf(cause));
  }
}

/** A Node worker server for JS query expressions, running each query inside an isolated node:vm context. */
export const createJsNodeServer = (): Serve => (task) => {
  if (!isWorkerTask(task) || task.kind !== "js") return Promise.resolve(refused());
  return Promise.resolve(evaluateInVm(task.query, task.json));
};
