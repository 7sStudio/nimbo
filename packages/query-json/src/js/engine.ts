// Worker-backed JavaScript expression TransformEngine (`id: "js"`).
// Syntax validation runs synchronously in `compile(query)`; evaluation runs in a dedicated, hardened Worker
// (Node `worker_threads` + `node:vm`, or browser Web Worker) with input cloning, real timeout/abort termination,
// and sandbox escape protection.
import type { CompiledTransform, RunOptions, TransformEngine, TransformResult } from "../engine.ts";
import { queryDefaults } from "../engine.ts";
import type { Result } from "../errors.ts";
import { ok } from "../errors.ts";
import { createWorkerClient } from "../worker/client.ts";
import { cancelled, timeoutError } from "../worker/job.ts";
import type { SpawnWorker } from "../worker/protocol.ts";
import { isTransformResult, toJsonText } from "../worker/protocol.ts";
import { spawnWorker } from "../worker/spawn.ts";
import { validateJsExpression } from "./validate.ts";

export type JsExprEngineOptions = {
  /** Wall-clock limit of a transform (`query.timeoutMs`); default 5 000. */
  readonly timeoutMs?: number;
  /** Heap cap of the worker thread in Node, in MB; default 512. */
  readonly memoryMb?: number;
};

/** A worker-isolated, hardened JavaScript expression TransformEngine (`id: "js"`). */
export const createJsExprEngine = (options: JsExprEngineOptions = {}): TransformEngine =>
  createJsExprEngineWith(options, spawnWorker);

/** createJsExprEngine over a given way to start its worker. */
export const createJsExprEngineWith = (
  options: JsExprEngineOptions,
  spawn: SpawnWorker,
): TransformEngine => {
  const client = createWorkerClient("js", options.memoryMb ?? queryDefaults.memoryMb, spawn);
  const defaultTimeoutMs = options.timeoutMs ?? queryDefaults.timeoutMs;

  const run = (
    query: string,
    json: unknown,
    runOptions: RunOptions = {},
  ): Promise<Result<TransformResult>> => {
    if (runOptions.signal?.aborted) return Promise.resolve({ ok: false, error: cancelled });
    const timeoutMs = runOptions.timeoutMs ?? defaultTimeoutMs;
    if (timeoutMs <= 0) return Promise.resolve({ ok: false, error: timeoutError(timeoutMs) });
    const text = toJsonText(json);
    if (!text.ok) return Promise.resolve(text);
    return client.run({ kind: "js", query, json: text.value }, isTransformResult, {
      timeoutMs,
      signal: runOptions.signal,
    });
  };

  return {
    id: "js",
    mode: "transform",
    load: () => Promise.resolve(),
    dispose: () => client.dispose(),
    compile: (query): Result<CompiledTransform> => {
      const checked = validateJsExpression(query);
      if (!checked.ok) return checked;
      return ok({
        query,
        transform: (json, runOptions) => run(checked.value, json, runOptions),
      });
    },
  };
};
