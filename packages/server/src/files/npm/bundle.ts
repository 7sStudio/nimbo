// Browser module bundling for /npm/: cancellable esbuild runs, workspace module transforms
// (TS/TSX/CSS/Vue + content-hashed freshness), sandboxed Vue SFC child driver (`vueCompile.ts`),
// package bundling plugin (`import.meta.url` rewriting, browser externals, input checks), and
// standalone package entry bundling.
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  BuildOptions,
  ImportKind,
  Metafile,
  OnLoadResult,
  OnResolveArgs,
  OnResolveResult,
  PartialMessage,
  Plugin,
  PluginBuild,
} from "esbuild";
import { context, transform } from "esbuild";
import { z } from "zod";

import { readRegularFile } from "../regularFile.js";
import type { BareImport, OnPackageLoad, Resolver } from "./cache.js";
import { bareUrlOf } from "./cache.js";
import type { Required } from "./commonJs.js";
import {
  commonJsMark,
  commonJsNames,
  enclosingNodeModules,
  nodeReadPaths,
  packageCommonJsNames,
  requirePrelude,
  withNamedExports,
} from "./commonJs.js";
import type { FieldsRead, FoundPackage, Identity } from "./resolve.js";
import {
  decided,
  findPackage,
  identityOf,
  isLinkedPackage,
  packageFileAllowed,
  packageSpecOf,
  parsedJson,
  patternEntry,
  resolveExtensions,
  resolveRelative,
} from "./resolve.js";
import type { Compiled, CompileRequest, Position } from "./vueCompile.js";

// --- Sandboxed Vue SFC child driver (`--permission`) ---

type VueSource = Omit<CompileRequest, "id" | "text">;

const maxVueSourceBytes = 8 * 1024 * 1024;
const vueCompileMs = 30_000;
const vueIdleMs = 5 * 60_000;
const requireHere = createRequire(import.meta.url);
const vueChildEntry = fileURLToPath(
  new URL(`./vueCompile${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

/** Resolves `@vue/compiler-sfc` matching the workspace's Vue 3 install (refuses Vue 2). */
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
      // Fall back to daemon's own compiler when absent beside workspace Vue.
    }
  }
  return requireHere.resolve("@vue/compiler-sfc");
}

const VueProblemSchema = z.object({
  text: z.string(),
  at: z.object({ line: z.number(), column: z.number() }).optional(),
});

const VueReplySchema = z.object({
  id: z.number(),
  compiled: z.union([
    z.object({
      ok: z.literal(true),
      code: z.string(),
      typed: z.boolean(),
      deps: z.array(z.string()),
    }),
    z.object({ ok: z.literal(false), problems: z.array(VueProblemSchema) }),
  ]),
});

type VueWaiting = {
  readonly done: (compiled: Compiled) => void;
  readonly fail: (error: Error) => void;
};

type VueWorker = {
  readonly child: ChildProcess;
  readonly waiting: Map<number, VueWaiting>;
  stderr: string;
  idle?: NodeJS.Timeout;
};

const vueWorkers = new Map<string, VueWorker>();
let vueRequestId = 0;

function settleVueWorker(worker: VueWorker): void {
  if (worker.waiting.size > 0) {
    clearTimeout(worker.idle);
    worker.child.channel?.ref();
    return;
  }
  worker.child.channel?.unref();
  worker.idle = setTimeout(() => worker.child.kill(), vueIdleMs);
  worker.idle.unref();
}

const tryRealpathSync = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

function vueReadPaths(compiler: string): readonly string[] {
  const paths = new Set<string>(nodeReadPaths());
  const ownCompiler = requireHere.resolve("@vue/compiler-sfc");
  for (const target of [vueChildEntry, compiler, ownCompiler]) {
    paths.add(target);
    const real = tryRealpathSync(target);
    if (real !== undefined) paths.add(real);
    for (const candidate of real === undefined ? [target] : [target, real]) {
      const nm = enclosingNodeModules(candidate);
      if (nm !== undefined) paths.add(nm);
    }
  }
  return [...paths];
}

const vueTypeExtensions = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".vue",
]);

const vueTypeCandidates = (base: string): readonly string[] => {
  const ext = extname(base).toLowerCase();
  const stem = ext === "" ? base : base.slice(0, base.length - ext.length);
  const mapped =
    ext === ".js"
      ? [`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`]
      : ext === ".mjs"
        ? [`${stem}.mts`, `${stem}.d.mts`]
        : ext === ".cjs"
          ? [`${stem}.cts`, `${stem}.d.cts`]
          : [];
  return [
    base,
    ...mapped,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    `${base}.js`,
    `${base}.vue`,
    join(base, "index.ts"),
    join(base, "index.d.ts"),
    join(base, "index.js"),
  ];
};

const relativeSpecifierPattern = /(?:from|import)\s+["'](\.\.?\/[^"']+)["']/gu;

/** Collects transitive relative type-import sources below `types.root`, enforcing path and symlink boundaries in the parent. */
async function collectVueTypeSources(
  entryPath: string,
  entryText: string,
  types: VueSource["types"],
): Promise<{
  readonly typeSources: Readonly<Record<string, string>>;
  readonly typeRealpaths: Readonly<Record<string, string>>;
}> {
  const typeSources: Record<string, string> = {};
  const typeRealpaths: Record<string, string> = {};
  const rootReal = await realpath(types.root).catch(() => types.root);
  const visited = new Set<string>([entryPath]);
  const queue: { readonly file: string; readonly text: string }[] = [
    { file: entryPath, text: entryText },
  ];
  const maxFiles = 64;
  for (
    let item = queue.shift();
    item !== undefined && visited.size <= maxFiles;
    item = queue.shift()
  ) {
    const dir = dirname(item.file);
    for (const match of item.text.matchAll(relativeSpecifierPattern)) {
      const spec = match[1];
      if (spec === undefined) continue;
      const base = resolve(dir, spec);
      for (const candidate of vueTypeCandidates(base)) {
        if (visited.has(candidate)) break;
        const real = await realpath(candidate).catch(() => undefined);
        if (!real?.startsWith(`${rootReal}${sep}`)) continue;
        const hidden = relative(rootReal, real)
          .split(sep)
          .some((segment) => segment.startsWith("."));
        if (hidden) continue;
        if (types.modulesOnly && !vueTypeExtensions.has(extname(real).toLowerCase())) continue;
        const read = await readRegularFile(real, maxVueSourceBytes);
        if (read.kind !== "read") continue;
        visited.add(candidate);
        visited.add(real);
        typeSources[candidate] = read.text;
        typeSources[real] = read.text;
        typeRealpaths[candidate] = real;
        typeRealpaths[real] = real;
        queue.push({ file: candidate, text: read.text });
        break;
      }
    }
  }
  return { typeSources, typeRealpaths };
}

function vueWorkerFor(compiler: string): VueWorker {
  const held = vueWorkers.get(compiler);
  if (held !== undefined) return held;
  const allowArgs = vueReadPaths(compiler).map((path) => `--allow-fs-read=${path}`);
  const child = spawn(
    process.execPath,
    ["--permission", ...allowArgs, "--max-old-space-size=1024", vueChildEntry, compiler],
    { stdio: ["ignore", "ignore", "pipe", "ipc"], env: { NODE_ENV: "development" } },
  );
  const worker: VueWorker = { child, waiting: new Map(), stderr: "" };
  vueWorkers.set(compiler, worker);
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    worker.stderr = `${worker.stderr}${chunk}`.slice(-2000);
  });
  child.on("message", (message) => {
    const reply = VueReplySchema.safeParse(message).data;
    if (reply !== undefined) worker.waiting.get(reply.id)?.done(reply.compiled);
  });
  const ended = (): void => {
    if (vueWorkers.get(compiler) === worker) vueWorkers.delete(compiler);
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

function compileVueIn(compiler: string, request: Omit<CompileRequest, "id">): Promise<Compiled> {
  const worker = vueWorkerFor(compiler);
  vueRequestId += 1;
  const id = vueRequestId;
  return new Promise((resolvePromise, rejectPromise) => {
    const finish = (): void => {
      clearTimeout(timer);
      worker.waiting.delete(id);
      settleVueWorker(worker);
    };
    const timer = setTimeout(() => {
      worker.child.kill("SIGKILL");
      finish();
      rejectPromise(
        new Error(`the Vue compiler ran past ${String(vueCompileMs / 1000)} s and was stopped`),
      );
    }, vueCompileMs);
    worker.waiting.set(id, {
      done: (compiled) => {
        finish();
        resolvePromise(compiled);
      },
      fail: (error) => {
        finish();
        rejectPromise(error);
      },
    });
    settleVueWorker(worker);
    worker.child.send({ ...request, id });
  });
}

function vueMessageOf(
  source: VueSource,
  text: string,
  lines: readonly string[],
  at?: Position,
): PartialMessage {
  if (at === undefined) return { text: `${source.name}: ${text}` };
  return {
    text,
    location: {
      file: source.name,
      line: at.line,
      column: Math.max(at.column - 1, 0),
      lineText: lines[at.line - 1] ?? "",
    },
  };
}

async function loadVueFile(source: VueSource): Promise<OnLoadResult> {
  const read = await readRegularFile(source.path, maxVueSourceBytes);
  if (read.kind !== "read") {
    const why = read.kind === "missing" ? "it is gone" : read.reason;
    return { errors: [{ text: `${source.name} cannot be read: ${why}` }] };
  }
  const lines = read.text.split("\n");
  let compiled: Compiled;
  try {
    const compiler = await compilerFor(dirname(source.path));
    const preloaded = await collectVueTypeSources(source.path, read.text, source.types);
    compiled = await compileVueIn(compiler, { ...source, text: read.text, ...preloaded });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { errors: [vueMessageOf(source, text, lines)] };
  }
  if (!compiled.ok) {
    return {
      errors: compiled.problems.map(({ text, at }) => vueMessageOf(source, text, lines, at)),
    };
  }
  return {
    contents: compiled.code,
    loader: compiled.typed ? "ts" : "js",
    resolveDir: dirname(source.path),
    watchFiles: [...compiled.deps],
  };
}

// --- Core esbuild runner & error formatting ---

export type Built = { readonly ok: true; readonly text: string } | { readonly ok: false };
export const refusal: { readonly ok: false } = { ok: false };

const commonEsbuild = {
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  logLevel: "silent",
  define: {
    "process.env.NODE_ENV": '"development"',
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
} as const;

export type Made = {
  readonly text: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
  readonly metafile: Metafile;
};

const fromCommonJs = (made: Made): boolean => {
  const entry = Object.values(made.metafile.outputs)[0]?.entryPoint;
  return entry !== undefined && made.metafile.inputs[entry]?.format === "cjs";
};

/** Runs one cancellable esbuild build, disposing the context on completion or abort. */
export async function buildUnder(options: BuildOptions, signal: AbortSignal): Promise<Made> {
  signal.throwIfAborted();
  const builder = await context({ ...commonEsbuild, ...options, metafile: true });
  const cancel = (): void => void builder.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const result = await builder.rebuild();
    signal.throwIfAborted();
    const files = (result.outputFiles ?? []).map(({ path, text }) => ({ path, text }));
    return { text: files[0]?.text ?? "", files, metafile: result.metafile };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    await builder.dispose();
  }
}

const BuildErrorsSchema = z
  .array(
    z.object({
      text: z.string(),
      location: z.object({ file: z.string(), line: z.number(), column: z.number() }).nullish(),
    }),
  )
  .min(1);

export function buildFailure(error: unknown): string {
  const errors = BuildErrorsSchema.safeParse(
    error instanceof Error ? Reflect.get(error, "errors") : undefined,
  ).data;
  if (errors === undefined) return error instanceof Error ? error.message : String(error);
  return errors
    .map(({ text, location }) =>
      location == null
        ? text
        : `${location.file}:${String(location.line)}:${String(location.column + 1)}: ${text}`,
    )
    .join("\n");
}

// --- Workspace module transform & versioned freshness ---

const belowOf = (root: string, path: string): string =>
  `./${relative(root, path).split(sep).join("/")}`;

const fileUrl = (root: string, path: string): string =>
  `/npm/${encodeURIComponent(belowOf(root, path))}`;

const markNonce = Math.random().toString(36).slice(2, 10);
const versionMark = (at: number): string => `__nimbo_${markNonce}_${String(at)}__`;

type WorkspaceSeen = {
  refused: boolean;
  readonly requires: Required[];
  readonly links: string[];
};

export type Transformed =
  | {
      readonly ok: true;
      readonly text: string;
      readonly links: readonly string[];
      readonly reads: readonly string[];
      readonly hasDefault: boolean;
    }
  | { readonly ok: false };

async function workspaceTargetOf(
  resolver: Resolver,
  spec: string,
  from: string,
  links: string[],
): Promise<{ readonly url: string; readonly found: boolean } | undefined> {
  if (!/^\.\.?(?:\/|$)/.test(spec)) {
    const url = await bareUrlOf(resolver, spec, from);
    return { url: url ?? `/npm/${spec}`, found: url !== undefined };
  }
  const resolved = await resolveRelative(resolver.root, from, spec);
  if (resolved.kind === "refused") return undefined;
  const url = fileUrl(resolver.root, resolved.path);
  if (resolved.kind === "missing") return { url, found: false };
  const real = await realpath(resolved.path).catch(() => undefined);
  if (real === undefined) return { url, found: true };
  const at = links.indexOf(real);
  const mark = versionMark(at < 0 ? links.push(real) - 1 : at);
  return { url: `${url}?v=${mark}`, found: true };
}

function workspaceExternals(resolver: Resolver, seen: WorkspaceSeen): Plugin {
  return {
    name: "nimbo-npm-externals",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point") return undefined;
        const spec = args.path;
        if (spec.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(spec))
          return { path: spec, external: true };
        const target = await workspaceTargetOf(resolver, spec, args.resolveDir, seen.links);
        if (target === undefined) {
          seen.refused = true;
          return { errors: [{ text: `${spec} is no module of the workspace` }] };
        }
        if (args.kind === "require-call")
          seen.requires.push({ url: target.url, spec, found: target.found });
        return { path: target.url, external: true };
      });
    },
  };
}

function workspaceVue(root: string, reads: Set<string>): Plugin {
  return {
    name: "nimbo-vue",
    setup(builder) {
      builder.onLoad({ filter: /\.vue$/, namespace: "file" }, async (args) => {
        const name = belowOf(root, args.path).slice("./".length);
        const loaded = await loadVueFile({
          path: args.path,
          name,
          types: { root, modulesOnly: true },
        });
        for (const file of loaded.watchFiles ?? []) reads.add(file);
        return loaded;
      });
    },
  };
}

function workspaceCss(root: string): Plugin {
  return {
    name: "nimbo-css",
    setup(builder) {
      builder.onLoad({ filter: /\.css$/, namespace: "file" }, async (args) => {
        const css = await readFile(args.path, "utf8");
        const id = belowOf(root, args.path).slice("./".length);
        const contents = [
          `const id = ${JSON.stringify(id)};`,
          `const css = ${JSON.stringify(css)};`,
          'if (typeof document !== "undefined") {',
          '  let el = document.querySelector(`style[data-nimbo-css="${CSS.escape(id)}"]`);',
          "  if (!el) {",
          '    el = document.createElement("style");',
          "    el.dataset.nimboCss = id;",
          "    document.head.appendChild(el);",
          "  }",
          "  el.textContent = css;",
          "}",
          "export default css;",
        ].join("\n");
        return { contents, loader: "js" };
      });
    },
  };
}

/** Transforms a single workspace source file (TS/TSX/JS/Vue/CSS) into a browser ES module. */
export async function transformFile(
  resolver: Resolver,
  path: string,
  signal: AbortSignal,
): Promise<Transformed> {
  const seen: WorkspaceSeen = { refused: false, requires: [], links: [] };
  const reads = new Set<string>();
  const plugins = [
    workspaceExternals(resolver, seen),
    workspaceVue(resolver.root, reads),
    workspaceCss(resolver.root),
  ];
  try {
    const made = await buildUnder(
      {
        entryPoints: [path],
        absWorkingDir: dirname(path),
        jsx: "automatic",
        plugins,
      },
      signal,
    );
    const commonJs = fromCommonJs(made);
    const text = commonJs ? withNamedExports(made.text, await commonJsNames(path)) : made.text;
    const prelude = requirePrelude(seen.requires, belowOf(resolver.root, path), text);
    const exported = Object.values(made.metafile.outputs)[0]?.exports ?? [];
    return {
      ok: true,
      text: `${prelude}${commonJs ? commonJsMark : ""}${text}`,
      links: seen.links,
      reads: [...reads],
      hasDefault: commonJs || exported.includes("default"),
    };
  } catch (error) {
    if (seen.refused) return refusal;
    throw error;
  }
}

type Scanned = Extract<Transformed, { ok: true }>;
type KnownFreshness = {
  readonly identity: string;
  readonly links: readonly string[];
  readonly reads: readonly string[];
};

const statStamp = (path: string): Promise<string> =>
  stat(path).then(
    (stats) => `${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeMs)}`,
    () => "none",
  );

/** Computes content-hashed versions across transitive workspace module imports. */
export function createFreshness(scan: (real: string, signal: AbortSignal) => Promise<Scanned>) {
  const known = new Map<string, KnownFreshness>();

  const scanned = async (real: string, signal: AbortSignal): Promise<Scanned> => {
    const identity = await statStamp(real);
    const made = await scan(real, signal);
    known.set(real, { identity, links: made.links, reads: made.reads });
    return made;
  };

  const linksOf = async (real: string, signal: AbortSignal): Promise<KnownFreshness> => {
    const identity = await statStamp(real);
    const held = known.get(real);
    if (held?.identity === identity) return held;
    const made = await scanned(real, signal);
    return { identity, links: made.links, reads: made.reads };
  };

  const versionOf = async (real: string, signal: AbortSignal): Promise<string> => {
    const seen = new Map<string, string>();
    const queue = [real];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (seen.has(file)) continue;
      const { identity, links, reads } = await linksOf(file, signal);
      seen.set(file, identity);
      for (const read of reads) if (!seen.has(read)) seen.set(read, await statStamp(read));
      queue.push(...links);
    }
    const lines = [...seen].map(([file, identity]) => `${file}\0${identity}`).sort();
    return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
  };

  const withVersions = async (made: Scanned, signal: AbortSignal): Promise<string> => {
    let text = made.text;
    for (const [at, link] of made.links.entries()) {
      text = text.replaceAll(versionMark(at), await versionOf(link, signal));
    }
    return text;
  };

  return { scanned, versionOf, withVersions };
}

export const latestModule = (url: string, version: string, hasDefault: boolean): string => {
  const target = JSON.stringify(`${url}?v=${version}`);
  return `export * from ${target};\n${hasDefault ? `export { default } from ${target};\n` : ""}`;
};

// --- Package esbuild plugin (`browser`/`imports` maps, `import.meta.url`, Vue, Node builtins) ---

export type Seen = {
  readonly requires: Required[];
  readonly imports: BareImport[];
  readonly identities: Map<string, Identity | undefined>;
};

export type Mode = {
  readonly split: boolean;
  readonly linked: boolean;
  readonly signal: AbortSignal;
  readonly entries?: readonly string[];
  readonly onLoad?: OnPackageLoad;
};

export type Bundling = {
  readonly name: string;
  readonly base: string;
  readonly subpath: string;
  readonly lookup: string;
  readonly folder: string;
  readonly exports: readonly string[];
  readonly stamp?: string;
};

const innerResolve = Symbol("nimbo inner resolve");
const builtinSpace = "nimbo-builtin";
const metaUrlVar = "__nimboImportMetaUrl";
const maxPackageSourceBytes = 64 * 1024 * 1024;

const isRequireKind = (kind: ImportKind): boolean => kind === "require-call";

async function entriesOf(builder: PluginBuild, pkg: Bundling, kind: ImportKind) {
  const resolved = await Promise.all(
    ["", ...pkg.exports].map(async (subpath) => {
      const options = { kind, resolveDir: pkg.lookup, pluginData: innerResolve };
      const found = await builder.resolve(`${pkg.name}${subpath}`, options);
      return found.errors.length === 0 && found.path !== ""
        ? [[found.path, `${pkg.base}${subpath}`] as const]
        : [];
    }),
  );
  return new Map(resolved.flat());
}

async function bareTarget(
  resolver: Resolver,
  spec: string,
  from: string,
  ctx: { readonly kind: ImportKind; readonly read: FieldsRead },
): Promise<{ readonly url: string | null; readonly spec: string } | undefined> {
  const decision = await decided(spec, from, isRequireKind(ctx.kind), ctx.read);
  if (decision?.kind === "esbuild") return undefined;
  const target = decision?.spec ?? spec;
  return { url: (await bareUrlOf(resolver, target, from)) ?? null, spec: target };
}

function ownEntry(builder: PluginBuild, pkg: Bundling, entries: readonly string[] | undefined) {
  let paths: Promise<Set<string>> | undefined;
  const pathsOf = async (): Promise<Set<string>> => {
    const resolved = await Promise.all(
      (entries ?? []).map((spec) =>
        builder.resolve(spec, {
          kind: "entry-point",
          resolveDir: pkg.lookup,
          pluginData: innerResolve,
        }),
      ),
    );
    return new Set(resolved.filter((found) => found.errors.length === 0).map(({ path }) => path));
  };
  return async (args: OnResolveArgs): Promise<boolean> => {
    if (entries === undefined || packageSpecOf(args.path)?.name !== pkg.name) return false;
    paths ??= pathsOf();
    const options = { kind: args.kind, resolveDir: args.resolveDir, pluginData: innerResolve };
    const resolved = await builder.resolve(args.path, options);
    return resolved.errors.length === 0 && (await paths).has(resolved.path);
  };
}

const builtinStandIn = (
  spec: string,
  from: string,
): string => `var message = (key) => ${JSON.stringify(
  `${spec} is a Node.js built-in module, which a page cannot load: ${from} reads `,
)} + ${JSON.stringify(spec)} + "." + key + ". Use it in a server cell.";
var thrower = new Proxy({}, { get(_, key) {
  if (typeof key === "symbol" || key === "then" || key === "__esModule") return undefined;
  throw new Error(message(String(key)));
} });
module.exports = new Proxy({}, { get: (_, key) => thrower[key], getPrototypeOf: () => thrower });
`;

async function isBuiltinImport(args: OnResolveArgs): Promise<boolean> {
  const imported = args.kind === "import-statement" || args.kind === "dynamic-import";
  if (!imported || !isBuiltin(args.path)) return false;
  const name = packageSpecOf(args.path)?.name ?? args.path;
  return (await findPackage(name, args.resolveDir)) === undefined;
}

function onBare(resolver: Resolver, seen: Seen, own: (args: OnResolveArgs) => Promise<boolean>) {
  const read: FieldsRead = new Map();
  return async (args: OnResolveArgs): Promise<OnResolveResult | undefined> => {
    if (args.pluginData === innerResolve || args.kind === "entry-point") return undefined;
    if (await isBuiltinImport(args)) return { path: args.path, namespace: builtinSpace };
    if (/^[a-z][a-z0-9+.-]*:/i.test(args.path)) return undefined;
    if (await own(args)) return undefined;
    const target = await bareTarget(resolver, args.path, args.resolveDir, {
      kind: args.kind,
      read,
    });
    if (target === undefined) return undefined;
    seen.imports.push({ spec: target.spec, from: args.resolveDir, url: target.url });
    const url = target.url ?? `/npm/${target.spec}`;
    if (isRequireKind(args.kind))
      seen.requires.push({ url, spec: args.path, found: target.url !== null });
    return { path: url, external: true };
  };
}

const nearPaths = new WeakMap<ReadonlyMap<string, string>, ReadonlySet<string>>();
const withoutExtension = (path: string): string =>
  path.slice(0, path.length - extname(path).length);

function nearEntry(entries: ReadonlyMap<string, string>, path: string): boolean {
  let near = nearPaths.get(entries);
  if (near === undefined) {
    const paths = new Set<string>();
    for (const file of entries.keys()) {
      const bare = withoutExtension(file);
      paths.add(file).add(bare);
      if (basename(bare) === "index") paths.add(dirname(file));
    }
    near = paths;
    nearPaths.set(entries, near);
  }
  return near.has(path) || near.has(withoutExtension(path));
}

function onRelative(builder: PluginBuild, pkg: Bundling, seen: Seen, resolver: Resolver) {
  const entriesFor = (kind: ImportKind): Promise<ReadonlyMap<string, string>> => {
    const key = [
      isRequireKind(kind) ? "require" : "import",
      pkg.lookup,
      pkg.base,
      pkg.stamp,
      ...pkg.exports,
    ];
    const memo = key.join("\0");
    const held = resolver.entries.get(memo);
    if (held !== undefined) return held;
    const made = entriesOf(builder, pkg, kind);
    resolver.entries.set(memo, made);
    made.catch(() => resolver.entries.delete(memo));
    return made;
  };
  return async (args: OnResolveArgs): Promise<OnResolveResult | undefined> => {
    if (args.pluginData === innerResolve || args.kind === "entry-point") return undefined;
    const entries = await entriesFor(args.kind);
    if (!nearEntry(entries, resolve(args.resolveDir, args.path))) return undefined;
    const options = { kind: args.kind, resolveDir: args.resolveDir, pluginData: innerResolve };
    const resolved = await builder.resolve(args.path, options);
    const url = entries.get(resolved.path);
    if (url === undefined || url === `${pkg.base}${pkg.subpath}`) return undefined;
    if (isRequireKind(args.kind)) seen.requires.push({ url, spec: args.path, found: true });
    return { path: url, external: true };
  };
}

async function withOwnUrl(pkg: Bundling, path: string): Promise<OnLoadResult | undefined> {
  const read = await readRegularFile(path, maxPackageSourceBytes);
  if (read.kind !== "read" || !read.text.includes("import.meta.url")) return undefined;
  const real = await realpath(path).catch(() => path);
  if (!real.startsWith(`${pkg.folder}${sep}`)) return undefined;
  const below = relative(pkg.folder, real).split(sep).map(encodeURIComponent).join("/");
  try {
    const { code } = await transform(read.text, {
      loader: "js",
      define: { "import.meta.url": metaUrlVar },
      sourcefile: path,
    });
    const declared = `var ${metaUrlVar} = new URL(${JSON.stringify(`${pkg.base}/${below}`)}, import.meta.url).href;\n`;
    return { contents: `${declared}${code}`, loader: "js", resolveDir: dirname(path) };
  } catch {
    return undefined;
  }
}

async function packageVue(pkg: Bundling, path: string): Promise<OnLoadResult> {
  const real = await realpath(path).catch(() => path);
  const below = relative(pkg.folder, real).split(sep);
  const folderUrl = below.slice(0, -1).map((segment) => `${encodeURIComponent(segment)}/`);
  return loadVueFile({
    path,
    name: `${pkg.name}/${below.join("/")}`,
    types: { root: pkg.folder, modulesOnly: isLinkedPackage(pkg.folder) },
    assetBase: `${pkg.base}/${folderUrl.join("")}`,
  });
}

type Cancelled = { readonly errors: { text: string }[] };

const until =
  <A, R>(signal: AbortSignal, callback: (args: A) => Promise<R | undefined>) =>
  (args: A): Promise<R | Cancelled | undefined> =>
    signal.aborted
      ? Promise.resolve({ errors: [{ text: "the build was cancelled" }] })
      : callback(args);

export function packagePlugin(resolver: Resolver, pkg: Bundling, seen: Seen, mode: Mode): Plugin {
  const { signal } = mode;
  return {
    name: "nimbo-npm-package",
    setup(builder) {
      const own = ownEntry(builder, pkg, mode.split ? mode.entries : undefined);
      builder.onResolve({ filter: /^[^./]/ }, until(signal, onBare(resolver, seen, own)));
      builder.onLoad({ filter: /.*/, namespace: builtinSpace }, (args) => ({
        contents: builtinStandIn(args.path, pkg.name),
        loader: "js",
      }));
      if (!mode.split) {
        builder.onResolve(
          { filter: /^\.\.?(?:\/|$)/ },
          until(signal, onRelative(builder, pkg, seen, resolver)),
        );
      }
      if (mode.onLoad !== undefined) {
        const hook = mode.onLoad;
        builder.onLoad(
          { filter: /.*/, namespace: "file" },
          until(signal, async (args) => {
            await hook({ name: pkg.name, split: mode.split, path: args.path, signal });
            return signal.aborted ? { errors: [{ text: "the build was cancelled" }] } : undefined;
          }),
        );
      }
      if (mode.linked) {
        builder.onLoad(
          { filter: /.*/, namespace: "file" },
          until(signal, async (args) => {
            seen.identities.set(args.path, await identityOf(args.path));
            return undefined;
          }),
        );
      }
      builder.onLoad(
        { filter: /\.vue$/, namespace: "file" },
        until(signal, (args) => packageVue(pkg, args.path)),
      );
      builder.onLoad(
        { filter: /\.[cm]?js$/, namespace: "file" },
        until(signal, (args) => withOwnUrl(pkg, args.path)),
      );
    },
  };
}

// --- Standalone package bundling & input verification ---

export type Bundled =
  | {
      readonly ok: true;
      readonly text: string;
      readonly inputs: readonly Identity[] | undefined;
      readonly imports: readonly BareImport[];
    }
  | { readonly ok: false };

const isVirtualInput = (input: string): boolean => /^(?:\(disabled\)|[a-z][\w-]*):/i.test(input);

const filesOf = (from: string, metafile: Metafile) =>
  Promise.all(
    Object.keys(metafile.inputs)
      .filter((input) => !isVirtualInput(input))
      .map(async (input) => ({ input, path: await realpath(resolve(from, input)) })),
  );

const pageEntries: Readonly<Record<string, string>> = { vue: "/dist/vue.esm-bundler.js" };
const ExportsFieldSchema = z.looseObject({ exports: z.unknown().optional() });

async function isSubpathExported(folder: string, subpath: string): Promise<boolean> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const fields =
    read.kind === "read" ? ExportsFieldSchema.safeParse(parsedJson(read.text)).data : undefined;
  if (fields?.exports === undefined) return true;
  const map = z.record(z.string(), z.unknown()).safeParse(fields.exports).data;
  if (map === undefined || !Object.keys(map).some((key) => key.startsWith("."))) return false;
  return Object.hasOwn(map, `.${subpath}`) || patternEntry(map, `.${subpath}`) !== undefined;
}

export async function entryOf(name: string, subpath: string, folder: string): Promise<string> {
  const page = subpath === "" ? pageEntries[name] : undefined;
  if (page !== undefined) {
    const file = await stat(join(folder, page)).catch(() => undefined);
    return file?.isFile() === true ? `${name}${page}` : name;
  }
  if (subpath === "" || (await isSubpathExported(folder, subpath))) return `${name}${subpath}`;
  const path = join(folder, ...subpath.slice(1).split("/"));
  const file = await stat(path).catch(() => undefined);
  return file?.isFile() === true && /\.(?:[cm]?js|jsx|vue)$/i.test(path)
    ? path
    : `${name}${subpath}`;
}

/** Scoped read directories for CJS runtime export probing: never workspace root, `.env`, or `.nimbo`. */
export function probeReadDirs(root: string, folder: string): readonly string[] {
  const dirs = [join(root, "node_modules")];
  if (folder !== root && !root.startsWith(`${folder}${sep}`)) dirs.push(folder);
  return dirs;
}

async function standaloneTextOf(
  made: Made,
  seen: Seen,
  pkg: { readonly name: string; readonly lookup: string; readonly folder: string },
  root: string,
  signal: AbortSignal,
) {
  if (!fromCommonJs(made))
    return `${requirePrelude(seen.requires, pkg.name, made.text)}${made.text}`;
  const entry = Object.values(made.metafile.outputs)[0]?.entryPoint ?? "";
  const file = await realpath(resolve(pkg.lookup, entry));
  const readDirs = probeReadDirs(root, pkg.folder);
  const names = (await packageCommonJsNames([file], signal, readDirs)).get(file) ?? [];
  signal.throwIfAborted();
  const text = withNamedExports(made.text, names);
  return `${requirePrelude(seen.requires, pkg.name, text)}${commonJsMark}${text}`;
}

/** Verifies every build input stays inside `folder` and obeys the package path rule. */
export async function checkedInputs(
  folder: string,
  lookup: string,
  metafile: Metafile,
  seen: Seen,
): Promise<
  { readonly ok: true; readonly inputs: readonly Identity[] | undefined } | typeof refusal
> {
  const files = await filesOf(lookup, metafile);
  const escaped = files.filter(({ path }) => !path.startsWith(`${folder}${sep}`));
  if (escaped.length > 0) {
    throw new Error(
      `it reads ${escaped.map(({ input }) => input).join(", ")}, outside the package`,
    );
  }
  if (!files.every(({ path }) => packageFileAllowed(folder, path))) return refusal;
  const identities = files.map(({ path }) => seen.identities.get(path));
  const taken = identities.every((identity) => identity !== undefined);
  return { ok: true, inputs: taken ? identities : undefined };
}

/** Bundles one standalone package entry into a browser ES module. */
export async function bundlePackage(
  pkg: {
    readonly name: string;
    readonly subpath: string;
    readonly base: string;
    readonly found: FoundPackage;
    readonly siblings: readonly string[];
  },
  resolver: Resolver,
  signal: AbortSignal,
  onLoad?: OnPackageLoad,
): Promise<Bundled> {
  const { folder, lookup } = pkg.found;
  const seen: Seen = { requires: [], imports: [], identities: new Map() };
  const manifest = await identityOf(join(folder, "package.json"));
  const stamp = `${String(manifest?.size)}:${String(manifest?.mtimeMs)}`;
  const bundling: Bundling = {
    ...pkg,
    lookup,
    folder,
    exports: pkg.siblings.filter((sub) => sub !== ""),
    stamp,
  };
  const plugins = [
    packagePlugin(resolver, bundling, seen, {
      split: false,
      linked: isLinkedPackage(folder),
      signal,
      ...(onLoad === undefined ? {} : { onLoad }),
    }),
  ];
  const entryPoints = [await entryOf(pkg.name, pkg.subpath, folder)];
  const made = await buildUnder(
    {
      entryPoints,
      absWorkingDir: lookup,
      plugins,
      resolveExtensions: [...resolveExtensions],
    },
    signal,
  );
  const checked = await checkedInputs(folder, lookup, made.metafile, seen);
  if (!checked.ok) return refusal;
  const text = await standaloneTextOf(
    made,
    seen,
    { name: pkg.name, lookup, folder },
    resolver.root,
    signal,
  );
  return { ok: true, text, inputs: checked.inputs, imports: seen.imports };
}
