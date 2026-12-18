// Fixture packages and probes for the tests of a package's split bundle at /npm/: /npm/ over a test
// workspace with its builds counted from the log, packages of each shape the bundler meets, and
// deterministic mtime/abort helpers.
import { mkdir, realpath, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Workspace } from "@jsnb/test-tools/workspace";

import type { OnPackageLoad } from "../files/npm/cache.js";
import type { NpmModule } from "../files/npm/npmModules.js";
import { createNpmModules } from "../files/npm/npmModules.js";

const json = (value: unknown): string => `${JSON.stringify(value)}\n`;

type Logged = { readonly fields: Readonly<Record<string, unknown>>; readonly message: string };

/** /npm/ over the workspace, with the daemon's cache folder, its builds counted from the log. */
export async function modulesOf(
  ws: Workspace,
  options: {
    readonly timeoutMs?: number;
    readonly concurrency?: number;
    readonly onLoad?: OnPackageLoad;
  } = {},
) {
  const root = await realpath(ws.dir);
  await mkdir(join(root, ".nimbo/cache/npm"), { recursive: true }); // as the daemon makes it at its start
  const logged: Logged[] = [];
  const note = (fields: Readonly<Record<string, unknown>>, message: string): void => {
    logged.push({ fields, message });
  };
  const npm = createNpmModules(
    { root, cacheDir: join(root, ".nimbo/cache/npm") },
    {
      timeoutMs: options.timeoutMs ?? 30_000,
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(options.onLoad === undefined ? {} : { onLoad: options.onLoad }),
      log: { info: note, warn: note },
    },
  );
  const get = (rest: string): Promise<NpmModule> => npm(rest, new AbortController().signal);
  const noted = (part: string): number =>
    logged.filter(({ message }) => message.includes(part)).length;
  return { npm, get, builds: () => noted("bundling"), noted, root };
}

/** A module's text; throws the failure of a module that could not be made. */
export const body = (answer: NpmModule): string => {
  if (!answer.ok) throw answer.error ?? new Error(`status ${String(answer.status)}`);
  if (!("body" in answer)) throw new Error("a file, not a module");
  return answer.body;
};

const esm = (name: string, version: string, exports: unknown): string =>
  json({ name, version, type: "module", exports });

/** `many`: an entry that re-exports `count` modules, each also a subpath export, all sharing one module with state. */
export function manyModules(count: number, version = "1.0.0"): Record<string, string> {
  const names = Array.from({ length: count }, (_, at) => `m${String(at)}`);
  const files: Record<string, string> = {
    "node_modules/many/package.json": esm("many", version, {
      ".": "./index.js",
      ...Object.fromEntries(names.map((name) => [`./${name}`, `./${name}.js`])),
    }),
    "node_modules/many/shared.js": "export const calls = { count: 0 };\n",
    "node_modules/many/index.js": `${names.map((name) => `export * from "./${name}.js";`).join("\n")}\n`,
  };
  for (const name of names) {
    files[`node_modules/many/${name}.js`] =
      `import { calls } from "./shared.js";\nexport const ${name} = () => ++calls.count;\n`;
  }
  return files;
}

/**
 * `cjs-pair` (CommonJS, two entries sharing a module, a literal require of `cjs-dep` and of itself), and `lib-a` and
 * `lib-b`, which both import `counter`, a module with state.
 */
export const sharingPackages: Readonly<Record<string, string>> = {
  "node_modules/counter/package.json": esm("counter", "2.0.0", "./index.js"),
  "node_modules/counter/index.js":
    "export const state = { n: 0 };\nexport const bump = () => ++state.n;\n",
  "node_modules/cjs-pair/package.json": json({
    name: "cjs-pair",
    version: "1.0.0",
    exports: { ".": "./index.js", "./extra": "./extra.js" },
  }),
  "node_modules/cjs-pair/shared.js": "module.exports = { hits: 0 };\n",
  "node_modules/cjs-pair/index.js":
    'const shared = require("./shared.js");\nconst dep = require("cjs-dep");\nexports.hit = () => ++shared.hits;\nexports.dep = dep.value;\n',
  "node_modules/cjs-pair/extra.js":
    'const shared = require("./shared.js");\nexports.hits = () => shared.hits;\nexports.self = require("cjs-pair").hit;\n',
  "node_modules/cjs-dep/package.json": json({
    name: "cjs-dep",
    version: "1.0.0",
    main: "index.js",
  }),
  "node_modules/cjs-dep/index.js": "exports.value = 7;\n",
  "node_modules/lib-a/package.json": esm("lib-a", "1.0.0", "./index.js"),
  "node_modules/lib-a/index.js":
    'import { bump } from "counter";\nexport const a = () => bump();\n',
  "node_modules/lib-b/package.json": esm("lib-b", "1.0.0", "./index.js"),
  "node_modules/lib-b/index.js":
    'import { bump } from "counter";\nexport const b = () => bump();\n',
};

/** `cond`: entries under conditions, a types-only entry, a style one, and a pattern subpath that imports the main. */
export const conditionalPackage: Readonly<Record<string, string>> = {
  "node_modules/cond/package.json": json({
    name: "cond",
    version: "1.0.0",
    exports: {
      ".": { browser: "./browser.js", import: "./esm.js", default: "./cjs.js" },
      "./feature": { import: "./feature.mjs", require: "./feature.cjs" },
      "./types": { types: "./types.d.ts" },
      "./style.css": "./style.css",
      "./lib/*": "./lib/*.js",
    },
  }),
  "node_modules/cond/browser.js": 'export const where = "browser";\n',
  "node_modules/cond/esm.js": 'export const where = "esm";\n',
  "node_modules/cond/cjs.js": 'exports.where = "cjs";\n',
  "node_modules/cond/feature.mjs": 'export const feature = "import";\n',
  "node_modules/cond/feature.cjs": 'exports.feature = "require";\n',
  "node_modules/cond/types.d.ts": "export declare const x: number;\n",
  "node_modules/cond/style.css": "body { color: red; }\n",
  "node_modules/cond/lib/deep.js": 'import { where } from "cond";\nexport const deep = where;\n',
};

/** `own`, a linked package (its folder outside node_modules, a link to it inside), whose two entries share `v.js`. */
export const linkedPackage: Readonly<Record<string, string>> = {
  "libs/own/package.json": esm("own", "0.0.1", { ".": "./a.js", "./b": "./b.js" }),
  "libs/own/a.js": 'import { v } from "./v.js";\nexport const a = v;\n',
  "libs/own/b.js": 'import { v } from "./v.js";\nexport const b = v;\n',
  "libs/own/v.js": "export const v = 1;\n",
};

/** `uses-path`, which imports two Node built-ins, and `half`, one of whose entries does not parse. */
export const awkwardPackages: Readonly<Record<string, string>> = {
  "node_modules/uses-path/package.json": esm("uses-path", "1.0.0", "./index.js"),
  "node_modules/uses-path/index.js":
    'import { join } from "path";\nimport fs from "node:fs";\nexport const loaded = true;\nexport const joined = () => join("a", "b");\nexport const read = () => fs.readFileSync;\n',
  "node_modules/half/package.json": esm("half", "1.0.0", {
    ".": "./index.js",
    "./broken": "./broken.js",
  }),
  "node_modules/half/index.js": "export const fine = 1;\n",
  "node_modules/half/broken.js": "export const = ;\n",
};

/** `slow`: an entry over `count` modules, each importing a package that is not installed (a lookup each). */
export function slowPackage(count: number): Record<string, string> {
  const names = Array.from({ length: count }, (_, at) => `m${String(at)}`);
  const files: Record<string, string> = {
    "node_modules/slow/package.json": esm("slow", "1.0.0", "./index.js"),
    "node_modules/slow/index.js": `${names.map((name) => `export * from "./${name}.js";`).join("\n")}\n`,
  };
  for (const name of names) {
    files[`node_modules/slow/${name}.js`] = `import "absent-${name}";\nexport const ${name} = 1;\n`;
  }
  return files;
}

/** Writes `content` to `path` and explicitly advances mtime so cache invalidation never races clock resolution. */
export async function writeFresh(path: string, content: string): Promise<void> {
  const before = (await stat(path).catch(() => undefined))?.mtimeMs ?? Date.now();
  await writeFile(path, content);
  const next = new Date(Math.max(Date.now(), before) + 2000);
  await utimes(path, next, next);
}

/** Resolves once `signal` aborts, holding an active esbuild plugin hook without burning CPU. */
export const waitAbort = (signal: AbortSignal): Promise<void> =>
  signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });

/**
 * `many` with `broken` more exported entries that do not build, none of which its main imports; with `deep`, each
 * fails in a file of its own below it, which esbuild's error names instead of the entry.
 */
export function brokenEntries(count: number, broken: number, deep = false): Record<string, string> {
  const files = manyModules(count);
  const exports: Record<string, string> = { ".": "./index.js" };
  for (let at = 0; at < count; at += 1) exports[`./m${String(at)}`] = `./m${String(at)}.js`;
  for (let at = 0; at < broken; at += 1) {
    const name = `broken${String(at)}`;
    exports[`./${name}`] = `./${name}.js`;
    const failing = `export * from "./missing${String(at)}.js";\n`;
    files[`node_modules/many/${name}.js`] = deep ? `export * from "./deep/${name}.js";\n` : failing;
    if (deep) files[`node_modules/many/deep/${name}.js`] = failing;
  }
  files["node_modules/many/package.json"] = esm("many", "1.0.0", exports);
  return files;
}

/** Packages whose exports trouble a cache or a reader: `.` beside `./index`, and conditions nested 40 deep. */
export const oddExports: Readonly<Record<string, string>> = {
  "node_modules/twin/package.json": esm("twin", "1.0.0", {
    ".": "./main.js",
    "./index": "./other.js",
  }),
  "node_modules/twin/main.js": 'export const which = "main";\n',
  "node_modules/twin/other.js": 'export const which = "other";\n',
  "node_modules/deep/package.json": esm("deep", "1.0.0", {
    ".": Array.from({ length: 40 }).reduce<unknown>((inner) => ({ import: inner }), "./index.js"),
  }),
  "node_modules/deep/index.js": "export const deep = 1;\n",
};

/** `cased` exporting `./Item` beside `./item`, and `plain` (no `exports`) with a file `debounce.js`. */
export const casedPackages: Readonly<Record<string, string>> = {
  "node_modules/cased/package.json": esm("cased", "1.0.0", {
    "./Item": "./Upper.js",
    "./item": "./lower.js",
  }),
  "node_modules/cased/Upper.js": 'export const which = "Upper, longer";\n',
  "node_modules/cased/lower.js": 'export const which = "lower, longer";\n',
  "node_modules/plain/package.json": json({ name: "plain", version: "1.0.0", main: "index.js" }),
  "node_modules/plain/index.js": "exports.plain = 1;\n",
  "node_modules/plain/debounce.js": "exports.debounce = 1;\n",
  "node_modules/addons/package.json": esm("addons", "1.0.0", {
    ".": "./index.js",
    "./addons/*": "./examples/jsm/*",
  }),
  "node_modules/addons/index.js": "export const main = 1;\n",
  "node_modules/addons/examples/jsm/controls/OrbitControls.js": "export const orbit = 1;\n",
};
