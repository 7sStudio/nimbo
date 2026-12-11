// The TypeScript service host over a notebook's virtual files and the workspace on disk.
// Cell files and the built-in declarations live in memory; everything else is read from disk, versioned by mtime
// outside node_modules (an edited ./lib/prices.ts is seen) and constant inside it.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import ts from "typescript";

import type { Realm } from "./visibility.js";

/** In-memory files: the cells' virtual files and the built-in declarations, each with a version and cached snapshot. */
export type MemoryFiles = {
  readonly get: (
    fileName: string,
  ) =>
    | { readonly text: string; readonly version: number; readonly snapshot: ts.IScriptSnapshot }
    | undefined;
  readonly set: (fileName: string, text: string) => void;
  readonly delete: (fileName: string) => void;
};

export function createMemoryFiles(): MemoryFiles {
  const files = new Map<string, { text: string; version: number; snapshot: ts.IScriptSnapshot }>();
  let clock = 0;
  return {
    get: (fileName) => files.get(fileName),
    set: (fileName, text) => {
      const current = files.get(fileName);
      if (current?.text === text) return;
      clock += 1;
      files.set(fileName, { text, version: clock, snapshot: ts.ScriptSnapshot.fromString(text) });
    },
    delete: (fileName) => {
      files.delete(fileName);
    },
  };
}

/** `<dir>/node_modules/@types` for the workspace folder and each of its parents that has one. */
function workspaceTypeRoots(root: string): string[] {
  const roots: string[] = [];
  for (let dir = root; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", "@types");
    if (existsSync(candidate)) roots.push(candidate);
    if (dirname(dir) === dir) return roots;
  }
}

/** Resolved workspace tsconfig.json state with mtime stamp for change detection. */
export type WorkspaceTsConfig = {
  readonly configPath: string | undefined;
  readonly configFiles: readonly string[];
  readonly stamp: string;
  readonly options: ts.CompilerOptions;
};

function configFilesStamp(files: readonly string[]): string {
  return files
    .map((file) => `${file}:${String(ts.sys.getModifiedTime?.(file)?.getTime() ?? 0)}`)
    .join("|");
}

function resolveExtendedConfig(baseDir: string, specifier: string): string | undefined {
  const expanded = specifier.replace(/^\$\{configDir\}/u, baseDir);
  if (expanded.startsWith(".") || expanded.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(expanded)) {
    const candidate = resolve(baseDir, expanded);
    if (ts.sys.fileExists(candidate)) return candidate;
    if (!candidate.endsWith(".json") && ts.sys.fileExists(`${candidate}.json`))
      return `${candidate}.json`;
    const inside = join(candidate, "tsconfig.json");
    if (ts.sys.fileExists(inside)) return inside;
    return undefined;
  }
  for (let dir = baseDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", expanded);
    if (ts.sys.fileExists(candidate)) return candidate;
    if (!candidate.endsWith(".json") && ts.sys.fileExists(`${candidate}.json`))
      return `${candidate}.json`;
    const inside = join(candidate, "tsconfig.json");
    if (ts.sys.fileExists(inside)) return inside;
    if (dirname(dir) === dir) return undefined;
  }
}

function collectConfigFiles(entry: string): string[] {
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (filePath: string): void => {
    if (visited.has(filePath)) return;
    visited.add(filePath);
    ordered.push(filePath);
    const read = ts.readConfigFile(filePath, (file) => ts.sys.readFile(file));
    if (read.error || typeof read.config !== "object" || read.config === null) return;
    const rawExtends: unknown = Reflect.get(read.config, "extends");
    const specs =
      typeof rawExtends === "string"
        ? [rawExtends]
        : Array.isArray(rawExtends)
          ? rawExtends.filter((item): item is string => typeof item === "string")
          : [];
    const baseDir = dirname(filePath);
    for (const spec of specs) {
      const next = resolveExtendedConfig(baseDir, spec);
      if (next !== undefined) visit(next);
    }
  };
  visit(entry);
  return ordered;
}

/** Extracts workspace compiler options that are safe to merge beneath Nimbo's virtual-file invariants. */
function pickWorkspaceOptions(src: ts.CompilerOptions, configDir: string): ts.CompilerOptions {
  const allowed: ts.CompilerOptions = {};
  const baseUrl: unknown = Reflect.get(src, "baseUrl");
  if (src.paths !== undefined) {
    allowed.paths = src.paths;
    if (src.pathsBasePath === undefined && typeof baseUrl !== "string")
      allowed.pathsBasePath = configDir;
  }
  if (src.pathsBasePath !== undefined) allowed.pathsBasePath = src.pathsBasePath;
  if (typeof baseUrl === "string") Reflect.set(allowed, "baseUrl", baseUrl);
  if (src.rootDirs !== undefined) allowed.rootDirs = src.rootDirs;
  if (src.customConditions !== undefined) allowed.customConditions = src.customConditions;
  if (src.moduleSuffixes !== undefined) allowed.moduleSuffixes = src.moduleSuffixes;
  if (src.strict !== undefined) allowed.strict = src.strict;
  if (src.noImplicitAny !== undefined) allowed.noImplicitAny = src.noImplicitAny;
  if (src.strictNullChecks !== undefined) allowed.strictNullChecks = src.strictNullChecks;
  if (src.strictFunctionTypes !== undefined) allowed.strictFunctionTypes = src.strictFunctionTypes;
  if (src.strictBindCallApply !== undefined) allowed.strictBindCallApply = src.strictBindCallApply;
  if (src.strictPropertyInitialization !== undefined)
    allowed.strictPropertyInitialization = src.strictPropertyInitialization;
  if (src.noImplicitThis !== undefined) allowed.noImplicitThis = src.noImplicitThis;
  if (src.alwaysStrict !== undefined) allowed.alwaysStrict = src.alwaysStrict;
  if (src.useUnknownInCatchVariables !== undefined)
    allowed.useUnknownInCatchVariables = src.useUnknownInCatchVariables;
  if (src.noUncheckedIndexedAccess !== undefined)
    allowed.noUncheckedIndexedAccess = src.noUncheckedIndexedAccess;
  if (src.exactOptionalPropertyTypes !== undefined)
    allowed.exactOptionalPropertyTypes = src.exactOptionalPropertyTypes;
  if (src.noPropertyAccessFromIndexSignature !== undefined)
    allowed.noPropertyAccessFromIndexSignature = src.noPropertyAccessFromIndexSignature;
  if (src.noImplicitOverride !== undefined) allowed.noImplicitOverride = src.noImplicitOverride;
  if (src.noFallthroughCasesInSwitch !== undefined)
    allowed.noFallthroughCasesInSwitch = src.noFallthroughCasesInSwitch;
  if (src.allowUnreachableCode !== undefined)
    allowed.allowUnreachableCode = src.allowUnreachableCode;
  if (src.allowUnusedLabels !== undefined) allowed.allowUnusedLabels = src.allowUnusedLabels;
  if (src.experimentalDecorators !== undefined)
    allowed.experimentalDecorators = src.experimentalDecorators;
  if (src.emitDecoratorMetadata !== undefined)
    allowed.emitDecoratorMetadata = src.emitDecoratorMetadata;
  if (src.useDefineForClassFields !== undefined)
    allowed.useDefineForClassFields = src.useDefineForClassFields;
  if (src.lib !== undefined) allowed.lib = src.lib;
  if (src.jsxImportSource !== undefined) allowed.jsxImportSource = src.jsxImportSource;
  if (src.jsxFactory !== undefined) allowed.jsxFactory = src.jsxFactory;
  if (src.jsxFragmentFactory !== undefined) allowed.jsxFragmentFactory = src.jsxFragmentFactory;
  if (src.types !== undefined) allowed.types = src.types;
  if (src.typeRoots !== undefined) allowed.typeRoots = src.typeRoots;
  if (src.allowSyntheticDefaultImports !== undefined)
    allowed.allowSyntheticDefaultImports = src.allowSyntheticDefaultImports;
  return allowed;
}

/** Reads the workspace's nearest tsconfig.json (including `extends`), with mtime tracking. */
export function readWorkspaceConfig(root: string): WorkspaceTsConfig {
  const configPath = ts.findConfigFile(root, (file) => ts.sys.fileExists(file), "tsconfig.json");
  if (!configPath) return { configPath: undefined, configFiles: [], stamp: "", options: {} };
  const configFiles = collectConfigFiles(configPath);
  const stamp = configFilesStamp(configFiles);
  const read = ts.readConfigFile(configPath, (file) => ts.sys.readFile(file));
  if (read.error || read.config === undefined)
    return { configPath, configFiles, stamp, options: {} };
  const configDir = dirname(configPath);
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    configDir,
    undefined,
    configPath,
  );
  return {
    configPath,
    configFiles,
    stamp,
    options: pickWorkspaceOptions(parsed.options, configDir),
  };
}

/** True while the workspace's nearest tsconfig.json and its extended configs are unchanged on disk. */
export function isWorkspaceConfigCurrent(root: string, current: WorkspaceTsConfig): boolean {
  const configPath = ts.findConfigFile(root, (file) => ts.sys.fileExists(file), "tsconfig.json");
  if (configPath !== current.configPath) return false;
  if (configPath === undefined) return true;
  return configFilesStamp(current.configFiles) === current.stamp;
}

/** The compiler options for a realm, merging workspace tsconfig.json settings beneath notebook invariants. */
export function compilerOptions(
  realm: Realm,
  root: string,
  fallbackTypeRoots: readonly string[],
  workspace: ts.CompilerOptions = readWorkspaceConfig(root).options,
): ts.CompilerOptions {
  const shared: ts.CompilerOptions = {
    strict: workspace.strict ?? true,
    noImplicitAny: workspace.noImplicitAny ?? false,
    ...workspace,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.ReactJSX,
    resolveJsonModule: true,
    esModuleInterop: true,
    typeRoots: [
      ...new Set([
        ...(workspace.typeRoots ?? []),
        ...workspaceTypeRoots(root),
        ...fallbackTypeRoots,
      ]),
    ],
  };
  if (realm === "server") {
    return {
      ...shared,
      lib: [...new Set(["lib.esnext.d.ts", ...(workspace.lib ?? [])])],
      types: [...new Set(["node", ...(workspace.types ?? [])])],
    };
  }
  return {
    ...shared,
    lib: [
      ...new Set([
        "lib.esnext.d.ts",
        "lib.dom.d.ts",
        "lib.dom.iterable.d.ts",
        ...(workspace.lib ?? []),
      ]),
    ],
    types: [...new Set((workspace.types ?? []).filter((name) => name !== "node"))],
  };
}

const insideNodeModules = (fileName: string): boolean => fileName.includes("/node_modules/");

/** Snapshots of files on disk, read again when their version changes. */
function diskReader(libFolder: string) {
  const cache = new Map<string, { version: string; snapshot: ts.IScriptSnapshot }>();
  const version = (fileName: string): string =>
    insideNodeModules(fileName) || fileName.startsWith(libFolder)
      ? "0"
      : String(ts.sys.getModifiedTime?.(fileName)?.getTime() ?? 0);
  const snapshot = (fileName: string): ts.IScriptSnapshot | undefined => {
    const current = version(fileName);
    const cached = cache.get(fileName);
    if (cached?.version === current) return cached.snapshot;
    const text = ts.sys.readFile(fileName);
    if (text === undefined) return undefined;
    const fresh = ts.ScriptSnapshot.fromString(text);
    cache.set(fileName, { version: current, snapshot: fresh });
    return fresh;
  };
  return { version, snapshot };
}

/** A language service host for one realm: its root files, the shared memory files, the workspace on disk. */
export function createHost(options: {
  readonly root: string;
  readonly compilerOptions: ts.CompilerOptions;
  readonly memory: MemoryFiles;
  readonly rootFiles: () => readonly string[];
}): ts.LanguageServiceHost {
  const { memory } = options;
  const disk = diskReader(dirname(ts.getDefaultLibFilePath(options.compilerOptions)));
  const getCanonicalFileName = (fileName: string): string =>
    ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase();
  const moduleResolutionCache = ts.createModuleResolutionCache(
    options.root,
    getCanonicalFileName,
    options.compilerOptions,
  );
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => options.compilerOptions,
    getScriptFileNames: () => [...options.rootFiles()],
    getScriptVersion: (fileName) =>
      String(memory.get(fileName)?.version ?? `disk:${disk.version(fileName)}`),
    getScriptSnapshot: (fileName) => memory.get(fileName)?.snapshot ?? disk.snapshot(fileName),
    getCurrentDirectory: () => options.root,
    getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
    fileExists: (fileName) => memory.get(fileName) !== undefined || ts.sys.fileExists(fileName),
    readFile: (fileName, encoding) =>
      memory.get(fileName)?.text ?? ts.sys.readFile(fileName, encoding),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
    directoryExists: (dir) => ts.sys.directoryExists(dir),
    getDirectories: (dir) => ts.sys.getDirectories(dir),
    realpath: (path) => (memory.get(path) ? path : (ts.sys.realpath?.(path) ?? path)),
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    resolveModuleNameLiterals: (moduleLiterals, containingFile, redirectedReference, opts) =>
      moduleLiterals.map((literal) =>
        ts.resolveModuleName(
          literal.text,
          containingFile,
          opts,
          host,
          moduleResolutionCache,
          redirectedReference,
        ),
      ),
  };
  return host;
}
