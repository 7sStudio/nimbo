// The daemon's side of the language worker: started on first use, one request at a time
// in its order, answers correlated by id. A worker that dies is started again once; if it dies again within a minute,
// requests fail with LanguageUnavailable until the minute has passed.
import type { Worker as NodeWorker } from "node:worker_threads";

import { LanguageUnavailable } from "@jsnb/core";

import type { WorkerData, WorkerReply, WorkerTask } from "./protocol.js";

export class RequestSuperseded extends Error {
  constructor() {
    super("Request superseded by a newer request.");
    this.name = "RequestSuperseded";
  }
}

export type RequestOptions = {
  /** If another queued (not yet dispatched) request shares this key, supersede it immediately. */
  readonly supersedeKey?: string;
};

export type LanguageWorker = {
  readonly request: (task: WorkerTask, options?: RequestOptions) => Promise<unknown>;
  /** Ends the worker; the next request starts a new one. */
  readonly stop: () => Promise<void>;
  /** A worker thread is running (a close or a reset has nothing to do without one). */
  readonly running: () => boolean;
  /** Monotonic generation incremented each time a worker thread starts. */
  readonly generation: () => number;
};

export type WorkerOptions = WorkerData & {
  /** Heap cap of the worker thread, in MB. */
  readonly memoryMb?: number;
  /** Hears each worker started (the tests terminate it to see the restart). */
  readonly onStart?: (worker: NodeWorker) => void;
  readonly now?: () => number;
};

/**
 * From source (the tests), the worker's entry is TypeScript whose imports name `.js` files and whose workspace
 * packages resolve through their `development` condition: a data: module registers that resolution in the worker
 * thread, as tools/test/resolve-ts.mjs does for a kernel child, then imports the entry. Built, it is worker.js.
 */
function entryOf(): URL {
  if (!import.meta.url.endsWith(".ts")) return new URL("./worker.js", import.meta.url);
  const entry = new URL("./worker.ts", import.meta.url).href;
  const bootstrap = [
    'import { existsSync } from "node:fs";',
    'import { registerHooks } from "node:module";',
    'import { fileURLToPath } from "node:url";',
    "registerHooks({ resolve(specifier, context, next) {",
    '  const conditions = [...new Set([...context.conditions, "development"])];',
    '  if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL) {',
    '    const ts = new URL(specifier.replace(/\\.js$/, ".ts"), context.parentURL);',
    "    if (existsSync(fileURLToPath(ts))) return next(ts.href, { ...context, conditions });",
    "  }",
    "  return next(specifier, { ...context, conditions });",
    "} });",
    `await import(${JSON.stringify(entry)});`,
  ].join("\n");
  return new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`);
}
const restartWindowMs = 60_000;

type Pending = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
};

/** The requests waiting for the worker's answers, by id. */
function pendingRequests() {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  return {
    add: (waiting: Pending): number => {
      const id = nextId;
      nextId += 1;
      pending.set(id, waiting);
      return id;
    },
    answer: (reply: WorkerReply): void => {
      const waiting = pending.get(reply.id);
      pending.delete(reply.id);
      if (!waiting) return;
      if (reply.ok) waiting.resolve(reply.value);
      else waiting.reject(new Error(reply.message));
    },
    failAll: (reason: string): void => {
      for (const waiting of pending.values()) waiting.reject(new LanguageUnavailable({ reason }));
      pending.clear();
    },
  };
}

/** A new worker thread, its answers and its exit wired. */
function startWorker(
  options: WorkerOptions,
  onReply: (reply: WorkerReply) => void,
  onExit: (worker: NodeWorker) => void,
): NodeWorker {
  const { Worker } = process.getBuiltinModule("node:worker_threads");
  const started: NodeWorker = new Worker(entryOf(), {
    workerData: { root: options.root, fallbackTypeRoots: options.fallbackTypeRoots },
    resourceLimits: { maxOldGenerationSizeMb: options.memoryMb ?? 1536 },
  });
  started.unref();
  started.on("message", onReply);
  started.on("error", () => undefined); // the exit that follows reports it
  started.on("exit", () => {
    onExit(started);
  });
  options.onStart?.(started);
  return started;
}

type Queued = {
  readonly task: WorkerTask;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly supersedeKey?: string | undefined;
};

export function createLanguageWorker(options: WorkerOptions): LanguageWorker {
  const now = options.now ?? Date.now;
  const pending = pendingRequests();
  const queue: Queued[] = [];
  let inFlight = false;
  let worker: NodeWorker | undefined;
  let gen = 0;
  let deaths: number[] = [];
  const recentDeaths = (): number[] => deaths.filter((at) => now() - at < restartWindowMs);
  const failQueued = (reason: string): void => {
    const dropped = queue.splice(0, queue.length);
    for (const item of dropped) item.reject(new LanguageUnavailable({ reason }));
  };
  const running = (): NodeWorker => {
    if (worker) return worker;
    if (recentDeaths().length >= 2)
      throw new LanguageUnavailable({
        reason: "the language worker failed twice within a minute.",
      });
    gen += 1;
    worker = startWorker(options, onReply, onExit);
    return worker;
  };
  const pump = (): void => {
    if (inFlight) return;
    const next = queue.shift();
    if (!next) return;
    let target: NodeWorker;
    try {
      target = running();
    } catch (error) {
      next.reject(error instanceof Error ? error : new Error(String(error)));
      pump();
      return;
    }
    inFlight = true;
    const id = pending.add({
      resolve: (value) => {
        inFlight = false;
        next.resolve(value);
        pump();
      },
      reject: (error) => {
        inFlight = false;
        next.reject(error);
        pump();
      },
    });
    target.postMessage({ ...next.task, id });
  };
  const onReply = (reply: WorkerReply): void => {
    pending.answer(reply);
  };
  const onExit = (exited: NodeWorker): void => {
    if (worker !== exited) return;
    worker = undefined;
    inFlight = false;
    deaths = [...recentDeaths(), now()];
    const reason = "the language worker stopped; the next request starts it again.";
    pending.failAll(reason);
    failQueued(reason);
  };
  return {
    request: (task, reqOptions) =>
      new Promise((resolve, reject) => {
        const key = reqOptions?.supersedeKey;
        if (key !== undefined) {
          for (let i = queue.length - 1; i >= 0; i -= 1) {
            if (queue[i]?.supersedeKey === key) {
              const [stale] = queue.splice(i, 1);
              stale?.reject(new RequestSuperseded());
            }
          }
        }
        queue.push({ task, resolve, reject, supersedeKey: key });
        pump();
      }),
    running: () => worker !== undefined,
    generation: () => gen,
    stop: async () => {
      const current = worker;
      worker = undefined;
      inFlight = false;
      pending.failAll("the language service stopped.");
      failQueued("the language service stopped.");
      await current?.terminate();
    },
  };
}
