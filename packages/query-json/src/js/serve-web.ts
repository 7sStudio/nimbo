// Web Worker side of the JS expression engine: locks down Function / AsyncFunction / GeneratorFunction /
// AsyncGeneratorFunction constructors and strips network, storage, sub-worker, and messaging globals from the
// worker scope before any user expression runs.
import type { TransformResult } from "../engine.ts";
import type { Result } from "../errors.ts";
import { fail, messageOf, ok } from "../errors.ts";
import type { Serve } from "../worker/protocol.ts";
import { fromJsonText, isWorkerTask } from "../worker/protocol.ts";
import { blockedGlobals, scanJsExpression } from "./validate.ts";

const refused = (): Result<never> =>
  fail(
    "unavailable",
    "The JS worker received a task it does not run. Reload the page or restart the daemon.",
  );

const globalsToStrip = [
  ...blockedGlobals,
  "eval",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "onmessage",
  "onerror",
  "onmessageerror",
] as const;

function stripProperty(target: object, name: string): void {
  try {
    Object.defineProperty(target, name, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    // Non-configurable property on this prototype; try deleting or overriding on the instance instead.
    try {
      Reflect.deleteProperty(target, name);
    } catch {
      // Property is fixed by the host runtime and shadowed via parameter bindings.
    }
  }
}

function lockConstructor(proto: unknown): void {
  if (typeof proto !== "object" && typeof proto !== "function") return;
  if (proto === null) return;
  try {
    Object.defineProperty(proto, "constructor", {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    // Already non-configurable.
  }
}

const protoOf = (value: object): object | null => {
  const proto: unknown = Object.getPrototypeOf(value);
  return typeof proto === "object" ? proto : null;
};

/** Strips dangerous network, storage, sub-worker, and messaging globals from `scope` and its prototype chain. */
export function stripWorkerGlobals(scope: object): void {
  const targets: object[] = [];
  let current: object | null = scope;
  while (current !== null && current !== Object.prototype) {
    targets.push(current);
    current = protoOf(current);
  }
  for (const target of targets) {
    for (const name of globalsToStrip) {
      if (Object.hasOwn(target, name)) stripProperty(target, name);
    }
  }
  for (const name of globalsToStrip) {
    stripProperty(scope, name);
  }
}

/**
 * Hardens a Web Worker global scope in place: locks down function prototype constructors so
 * `(() => {}).constructor("...")()` cannot synthesize code, and strips network/storage/messaging globals
 * from `scope` and its prototype chain. Call AFTER capturing `postMessage` and registering the message listener.
 */
export function hardenWebWorker(scope: object): void {
  const asyncFn = async (): Promise<void> => {
    await Promise.resolve();
  };
  const genFn = function* (): Generator<never> {
    // empty generator prototype witness
  };
  const asyncGenFn = async function* (): AsyncGenerator<never> {
    // empty async generator prototype witness
  };
  lockConstructor(Function.prototype);
  lockConstructor(protoOf(asyncFn));
  lockConstructor(protoOf(genFn));
  lockConstructor(protoOf(asyncGenFn));
  stripWorkerGlobals(scope);
}

/**
 * A Web Worker server for JS query expressions. Captures intrinsic `Function` and `JSON` helpers at creation time
 * so `hardenWebWorker(self)` can subsequently remove `globalThis.Function` and `Function.prototype.constructor`
 * without preventing the server from compiling incoming expressions.
 */
export function createJsWebServer(): Serve {
  // Capture intrinsics before hardenWebWorker locks down globalThis.Function and prototype constructors.
  const RawFunction = Function;
  const jsonStringify = JSON.stringify;
  const jsonParse = JSON.parse;
  const stringify = (value: unknown): string | undefined => jsonStringify(value);
  const parse = (text: string): unknown => jsonParse(text);
  const isArray = Array.isArray;
  const apply = Reflect.apply;

  const evaluate = (query: string, jsonText: string): Result<TransformResult> => {
    const scanned = scanJsExpression(query);
    if (!scanned.ok) return scanned;
    const parsed = fromJsonText(jsonText);
    if (!parsed.ok) return parsed;

    let evaluator: unknown;
    try {
      evaluator = RawFunction(
        "$",
        ...blockedGlobals,
        `"use strict";\nreturn (\n${scanned.value}\n);`,
      );
    } catch (cause) {
      return fail("syntax", messageOf(cause));
    }
    if (typeof evaluator !== "function") return fail("syntax", "expression did not compile");

    try {
      const value: unknown = apply(evaluator, undefined, [parsed.value]);
      if (value === undefined) return ok({ value: undefined, count: 0 });
      const count = isArray(value) ? value.length : 1;
      const encoded = stringify(value);
      if (encoded === undefined) {
        return fail("runtime", "Query expression returned a non-JSON value.");
      }
      const clean: unknown = parse(encoded);
      return ok({ value: clean, count });
    } catch (cause) {
      return fail("runtime", messageOf(cause));
    }
  };

  return (task) => {
    if (!isWorkerTask(task) || task.kind !== "js") return Promise.resolve(refused());
    return Promise.resolve(evaluate(task.query, task.json));
  };
}
