// CommonJS browser interop for /npm/: static named-export discovery (cjs-module-lexer),
// sandboxed `--permission` runtime key probing for UMD/IIFE packages, named-export shimming,
// and module-scoped `require()` preludes for standalone and split bundles.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, parse as parsePath, sep } from "node:path";

import { init, parse } from "cjs-module-lexer";

import { readRegularFile } from "../regularFile.js";

// --- Sandboxed runtime export probing (`--permission`) ---

const loadMs = 5_000;
const maxNames = 5_000;
const maxNameLength = 256;

const probeScript = `"use strict";
const { createRequire } = require("node:module");
const keys = Object.keys;
const send = process.send.bind(process);
const exit = process.exit.bind(process);
const files = JSON.parse(process.argv[1]);
const found = {};
for (const file of files) {
  try {
    const value = createRequire(file)(file);
    found[file] = value !== null && (typeof value === "object" || typeof value === "function") ? keys(value) : [];
  } catch {
    found[file] = null;
  }
}
send({ nimboLoaded: found }, () => exit(0));
`;

const identifierPattern = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

/** Whether `name` is a valid JavaScript identifier name. */
const isIdentifier = (name: string): boolean => identifierPattern.test(name);

const tryRealpath = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/** Safe read paths for Node's own installation root, never returning `/` or `$HOME`. */
export function nodeReadPaths(): readonly string[] {
  const home = homedir();
  const realHome = tryRealpath(home) ?? home;
  const blocked = (candidate: string): boolean =>
    candidate === parsePath(candidate).root ||
    candidate === home ||
    candidate === realHome ||
    home.startsWith(`${candidate}${sep}`) ||
    realHome.startsWith(`${candidate}${sep}`);
  const paths = new Set<string>();
  const execs = new Set([process.execPath]);
  const realExec = tryRealpath(process.execPath);
  if (realExec !== undefined) execs.add(realExec);
  for (const exec of execs) {
    const installRoot = dirname(dirname(exec));
    paths.add(blocked(installRoot) ? exec : installRoot);
  }
  return [...paths];
}

/** The outermost `node_modules` directory enclosing `path`, if `path` lies inside one. */
export function enclosingNodeModules(path: string): string | undefined {
  const marker = `${sep}node_modules${sep}`;
  const at = path.indexOf(marker);
  if (at >= 0) return path.slice(0, at + sep.length + "node_modules".length);
  if (path.endsWith(`${sep}node_modules`)) return path;
  return undefined;
}

function commonJsReadPaths(
  files: readonly string[],
  extraDirs: readonly string[],
): readonly string[] {
  const paths = new Set<string>(nodeReadPaths());
  for (const dir of extraDirs) {
    paths.add(dir);
    const real = tryRealpath(dir);
    if (real !== undefined) paths.add(real);
  }
  for (const file of files) {
    paths.add(file);
    const real = tryRealpath(file);
    if (real !== undefined) paths.add(real);
    for (const candidate of real === undefined ? [file] : [file, real]) {
      const nm = enclosingNodeModules(candidate);
      if (nm !== undefined) paths.add(nm);
    }
  }
  return [...paths];
}

function namesIn(message: unknown, file: string): string[] {
  const found: unknown = Reflect.get(Object(Reflect.get(Object(message), "nimboLoaded")), file);
  if (!Array.isArray(found)) return [];
  return found
    .filter(
      (name): name is string =>
        typeof name === "string" &&
        name.length <= maxNameLength &&
        name.isWellFormed() &&
        isIdentifier(name),
    )
    .slice(0, maxNames);
}

function loadedNames(
  files: readonly string[],
  signal: AbortSignal,
  readDirs: readonly string[],
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (files.length === 0 || signal.aborted) return Promise.resolve(names);
  const allowArgs = commonJsReadPaths(files, readDirs).map((dir) => `--allow-fs-read=${dir}`);
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--permission",
        ...allowArgs,
        "--max-old-space-size=512",
        "-e",
        probeScript,
        JSON.stringify(files),
      ],
      { stdio: ["ignore", "ignore", "ignore", "ipc"], env: { NODE_ENV: "development" } },
    );
    let message: unknown;
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const file of files) {
        const found = namesIn(message, file);
        if (found.length > 0) names.set(file, found);
      }
      resolve(names);
    };
    const stop = (): void => {
      message = undefined;
      done();
    };
    const timer = setTimeout(stop, loadMs);
    signal.addEventListener("abort", stop, { once: true });
    child.once("message", (sent) => {
      message = sent;
    });
    child.once("error", stop);
    child.once("close", done);
  });
}

// --- Static CJS export lexing & esbuild wrapper ---

const maxSourceBytes = 64 * 1024 * 1024;
const reservedExports = new Set(["default", "module.exports", "__nimboCjs"]);

let lexerReady: Promise<void> | undefined;

async function collectExports(file: string, names: Set<string>, seen: Set<string>): Promise<void> {
  if (seen.has(file)) return;
  seen.add(file);
  const read = await readRegularFile(file, maxSourceBytes);
  if (read.kind !== "read") return;
  const found = parse(read.text, file);
  for (const name of found.exports) names.add(name);
  const require = createRequire(file);
  for (const spec of found.reexports) {
    let target: string;
    try {
      target = require.resolve(spec);
    } catch {
      continue;
    }
    if (isAbsolute(target) && [".js", ".cjs", ""].includes(extname(target))) {
      await collectExports(target, names, seen);
    }
  }
}

/** Named exports Node gives an import of the CommonJS file `file`, `default` aside. */
export async function commonJsNames(file: string): Promise<string[]> {
  try {
    await (lexerReady ??= init());
    const names = new Set<string>();
    await collectExports(file, names, new Set());
    return [...names].filter((name) => !reservedExports.has(name));
  } catch {
    return [];
  }
}

/** Named exports of a package's CommonJS entries (static lexer + sandboxed runtime keys, omitting `then`). */
export async function packageCommonJsNames(
  files: readonly string[],
  signal: AbortSignal,
  readDirs: readonly string[] = [],
): Promise<Map<string, string[]>> {
  const unique = [...new Set(files)];
  const [lexed, loaded] = await Promise.all([
    Promise.all(unique.map((file) => commonJsNames(file))),
    loadedNames(unique, signal, readDirs),
  ]);
  return new Map(
    unique.map((file, at) => {
      const names = new Set(lexed[at]);
      for (const name of loaded.get(file) ?? []) {
        if (!reservedExports.has(name) && name !== "then") names.add(name);
      }
      return [file, [...names]];
    }),
  );
}

/** Rewrites esbuild's `export default require_x();` ending to also expose named CommonJS exports. */
export function withNamedExports(text: string, names: readonly string[]): string {
  const endings = [...text.matchAll(/^export default (require_[\w$]+)\(\);$/gm)];
  const ending = endings.at(-1);
  if (ending?.[1] === undefined) return text;
  const values = names.map(
    (name, at) =>
      `var __nimboNamed${String(at)} = __nimboModule == null ? void 0 : __nimboModule[${JSON.stringify(name)}];\n`,
  );
  const exported = names.map((name, at) => `__nimboNamed${String(at)} as ${JSON.stringify(name)}`);
  const exports = ["__nimboModule as default", '__nimboModule as "module.exports"', ...exported];
  const statement = `var __nimboModule = ${ending[1]}();\n${values.join("")}export { ${exports.join(", ")} };`;
  return `${text.slice(0, ending.index)}${statement}${text.slice(ending.index + ending[0].length)}`;
}

// --- Module-scoped `require()` preludes ---

export type Required = { readonly url: string; readonly spec: string; readonly found: boolean };

/** Export marking a bundle built from a CommonJS entry so requiring modules unwrap `default`. */
export const commonJsMark = "export const __nimboCjs = true;\n";

const requireOf = `((found, missing, from) => {
  const valueOf = (ns) => (ns.__nimboCjs === true && "default" in ns ? ns.default : ns);
  const exportsOf = (ns) => {
    try {
      return valueOf(ns);
    } catch {
      return new Proxy({}, { get: (_, key) => { try { return valueOf(ns)[key]; } catch { return undefined; } } });
    }
  };
  return (spec) => {
    const ns = found.get(spec);
    if (ns !== undefined) return exportsOf(ns);
    const name = missing.get(spec);
    const error = new Error(name === undefined
      ? from + " calls require(" + JSON.stringify(spec) + ") with a name computed at run time,"
        + " which the page cannot load: the daemon bundles only what a require names literally."
        + " Import that module in the cell, or use " + from + " from a server cell."
      : "Cannot find module '" + name + "'\\nRequire stack:\\n- " + from);
    error.name = name === undefined ? "RequireUnsupported" : "Error";
    if (name !== undefined) error.code = "MODULE_NOT_FOUND";
    throw error;
  };
})`;

const callsRequire = (text: string): boolean => /^var __require = /m.test(text);

/** Prelude for a standalone bundle making literal requires or calling esbuild's `__require`. */
export function requirePrelude(requires: readonly Required[], from: string, text: string): string {
  if (requires.length === 0 && !callsRequire(text)) return "";
  const urls = [...new Set(requires.filter((required) => required.found).map(({ url }) => url))];
  const imports = urls.map(
    (url, at) => `import * as __nimboRequired${String(at)} from ${JSON.stringify(url)};\n`,
  );
  const found = urls
    .map((url, at) => `[${JSON.stringify(url)}, __nimboRequired${String(at)}]`)
    .join(", ");
  const missing = requires
    .filter((required) => !required.found)
    .map(({ url, spec }) => `[${JSON.stringify(url)}, ${JSON.stringify(spec)}]`)
    .join(", ");
  const made = `const require = ${requireOf}(new Map([${found}]), new Map([${missing}]), ${JSON.stringify(from)});\n`;
  return `${imports.join("")}${made}`;
}

const registryOf = (base: string): string =>
  `(globalThis[Symbol.for(${JSON.stringify(`nimbo.require ${base}`)})] ??= new Map())`;

/** Prelude for one output of a split bundle, sharing required modules through a per-package registry. */
export function splitPrelude(
  requires: readonly Required[],
  pkg: { readonly name: string; readonly base: string },
  text: string,
): string {
  const urls = [
    ...new Set(
      requires
        .filter(({ found, url }) => found && text.includes(`__require(${JSON.stringify(url)})`))
        .map(({ url }) => url),
    ),
  ];
  const imports = urls.map(
    (url, at) => `import * as __nimboRequired${String(at)} from ${JSON.stringify(url)};\n`,
  );
  const added = urls.map((url, at) => `.set(${JSON.stringify(url)}, __nimboRequired${String(at)})`);
  const registered = added.length === 0 ? "" : `${registryOf(pkg.base)}${added.join("")};\n`;
  if (!callsRequire(text)) return `${imports.join("")}${registered}`;
  const missing = requires
    .filter((required) => !required.found)
    .map(({ url, spec }) => `[${JSON.stringify(url)}, ${JSON.stringify(spec)}]`)
    .join(", ");
  const made = `const require = ${requireOf}(${registryOf(pkg.base)}, new Map([${missing}]), ${JSON.stringify(pkg.name)});\n`;
  return `${imports.join("")}${registered}${made}`;
}
