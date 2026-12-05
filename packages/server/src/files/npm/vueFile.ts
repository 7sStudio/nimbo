// Vue single-file components for the page: a `.vue` file, of the workspace or of a package, compiled into one ES
// module inside the esbuild build that serves it, by Vue's own @vue/compiler-sfc run in a child Node (vueCompile.ts).
// The compiler is the one the `vue` found from the file's folder depends on, so the code it writes matches the runtime
// the page imports (the same `/npm/vue`), else the daemon's own; Vue 2 is refused. One child per compiler, started on
// the first `.vue` file (never at the daemon's start), kept while it is used and stopped after some idle minutes; a
// compile past its time limit stops the child. Each problem of a compile is an esbuild error at its file, line and
// column, which the page shows as the import's failure.
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { OnLoadResult, PartialMessage } from "esbuild";
import { z } from "zod";

import { readRegularFile } from "../regularFile.js";
import { findPackage } from "./resolve.js";
import type { Compiled, CompileRequest, Position } from "./vueCompile.js";

/** A `.vue` file to compile. */
export type VueSource = Omit<CompileRequest, "id" | "text">;

/** A component's source, read here: far above any hand-written one. */
const maxSourceBytes = 8 * 1024 * 1024;

/** How long one compile may take before its child is stopped. */
const compileMs = 30_000;

/** How long an unused child is kept. */
const idleMs = 5 * 60_000;

const requireHere = createRequire(import.meta.url);

/** The child's entry: this folder's vueCompile, `.ts` from the source as `.js` once built. */
const childEntry = fileURLToPath(
  new URL(`./vueCompile${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

/**
 * The path of the compiler for a `.vue` file in `from`: the one the `vue` Node finds from there depends on, which the
 * module's own `import "vue"` loads in the page, else the daemon's own. Resolved only: nothing of it runs here.
 */
export async function compilerFor(from: string): Promise<string> {
  const vue = await findPackage("vue", from);
  if (vue !== undefined && Number(vue.version.split(".")[0]) < 3) {
    throw new Error(
      `the workspace has Vue ${vue.version}; single-file components compile for Vue 3 only`,
    );
  }
  if (vue !== undefined) {
    try {
      return createRequire(join(vue.folder, "package.json")).resolve("@vue/compiler-sfc");
    } catch {
      // a Vue whose compiler is not installed beside it: the daemon's own
    }
  }
  return requireHere.resolve("@vue/compiler-sfc");
}

const Problem = z.object({
  text: z.string(),
  at: z.object({ line: z.number(), column: z.number() }).optional(),
});

const Reply = z.object({
  id: z.number(),
  compiled: z.union([
    z.object({
      ok: z.literal(true),
      code: z.string(),
      typed: z.boolean(),
      deps: z.array(z.string()),
    }),
    z.object({ ok: z.literal(false), problems: z.array(Problem) }),
  ]),
});

type Waiting = {
  readonly done: (compiled: Compiled) => void;
  readonly fail: (error: Error) => void;
};

type Worker = {
  readonly child: ChildProcess;
  readonly waiting: Map<number, Waiting>;
  stderr: string;
  idle?: NodeJS.Timeout;
};

const workers = new Map<string, Worker>();
let lastId = 0;

/** The child that compiles with `compiler`, started when there is none. */
function workerFor(compiler: string): Worker {
  const held = workers.get(compiler);
  if (held !== undefined) return held;
  const child = spawn(
    process.execPath,
    ["--permission", "--allow-fs-read=*", "--max-old-space-size=1024", childEntry, compiler],
    { stdio: ["ignore", "ignore", "pipe", "ipc"], env: { NODE_ENV: "development" } },
  );
  const worker: Worker = { child, waiting: new Map(), stderr: "" };
  workers.set(compiler, worker);
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    worker.stderr = `${worker.stderr}${chunk}`.slice(-2000);
  });
  child.on("message", (message) => {
    const reply = Reply.safeParse(message).data;
    if (reply !== undefined) worker.waiting.get(reply.id)?.done(reply.compiled);
  });
  const ended = (): void => {
    if (workers.get(compiler) === worker) workers.delete(compiler);
    clearTimeout(worker.idle);
    const last = worker.stderr.trim().split("\n").at(-1) ?? "";
    const error = new Error(`the Vue compiler stopped${last === "" ? "" : `: ${last}`}`);
    for (const waiting of worker.waiting.values()) waiting.fail(error);
  };
  child.once("error", ended);
  child.once("close", ended);
  child.unref();
  child.channel?.unref();
  return worker;
}

/** The child's channel holds the daemon's loop only while a compile waits; an unused child goes after a while. */
function settle(worker: Worker): void {
  if (worker.waiting.size > 0) {
    clearTimeout(worker.idle);
    worker.child.channel?.ref();
    return;
  }
  worker.child.channel?.unref();
  worker.idle = setTimeout(() => worker.child.kill(), idleMs);
  worker.idle.unref();
}

/** One compile in the child of `compiler`. */
function compileIn(compiler: string, request: Omit<CompileRequest, "id">): Promise<Compiled> {
  const worker = workerFor(compiler);
  lastId += 1;
  const id = lastId;
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer);
      worker.waiting.delete(id);
      settle(worker);
    };
    const timer = setTimeout(() => {
      worker.child.kill("SIGKILL");
      finish();
      reject(new Error(`the Vue compiler ran past ${String(compileMs / 1000)} s and was stopped`));
    }, compileMs);
    worker.waiting.set(id, {
      done: (compiled) => {
        finish();
        resolve(compiled);
      },
      fail: (error) => {
        finish();
        reject(error);
      },
    });
    settle(worker);
    worker.child.send({ ...request, id });
  });
}

/** An esbuild error at `at` in the file (esbuild's columns are 0-based). */
function messageOf(
  source: VueSource,
  text: string,
  lines: readonly string[],
  at?: Position,
): PartialMessage {
  if (at === undefined) return { text: `${source.name}: ${text}` };
  const location = {
    file: source.name,
    line: at.line,
    column: Math.max(at.column - 1, 0),
    lineText: lines[at.line - 1] ?? "",
  };
  return { text, location };
}

/** What esbuild loads for a `.vue` file: the compiled module, or its compile errors. */
export async function loadVueFile(source: VueSource): Promise<OnLoadResult> {
  const read = await readRegularFile(source.path, maxSourceBytes);
  if (read.kind !== "read") {
    const why = read.kind === "missing" ? "it is gone" : read.reason;
    return { errors: [{ text: `${source.name} cannot be read: ${why}` }] };
  }
  const lines = read.text.split("\n");
  let compiled: Compiled;
  try {
    const compiler = await compilerFor(dirname(source.path));
    compiled = await compileIn(compiler, { ...source, text: read.text });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { errors: [messageOf(source, text, lines)] };
  }
  if (!compiled.ok) {
    return { errors: compiled.problems.map(({ text, at }) => messageOf(source, text, lines, at)) };
  }
  return {
    contents: compiled.code,
    loader: compiled.typed ? "ts" : "js",
    resolveDir: dirname(source.path),
    watchFiles: [...compiled.deps],
  };
}
