// Watches workspace-local modules (`./...`, `../...`) imported directly or transitively by server
// cells. When a watched file changes on disk, bumps monotonic version stamps for it and every
// transitive local importer, notifies the running kernel so the next import reloads with
// `?nimbo_v=<n>`, and marks affected server cells (and their downstream DAG dependents) stale.
import type { FSWatcher } from "node:fs";
import { lstatSync, readFileSync, realpathSync, statSync, watch } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { CellId, StaleMap } from "@jsnb/core";
import { afterEdit } from "@jsnb/core";
import type { ModuleVersions, NodeKernel } from "@jsnb/kernel-node";

import { debounced } from "../../files/debounced.js";
import type { SessionContext } from "./context.js";
import { restale } from "./edits.js";

const defaultDebounceMs = 120;
const maxScanBytes = 1024 * 1024;
const maxTrackedModules = 512;
const ignoredSegments = new Set(["node_modules", ".nimbo"]);
const localExtensions = [".ts", ".mts", ".js", ".mjs", ".json"] as const;
const scannableExtensions = new Set<string>([".ts", ".mts", ".js", ".mjs"]);

type FileStamp = {
  readonly exists: boolean;
  readonly mtimeMs: number;
  readonly size: number;
};

type ResolvedModule = {
  readonly rel: string;
  readonly abs: string;
};

const isRelativeImport = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../");

function canonicalDir(dir: string): string {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function realpathIfExists(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function toSafeRelative(root: string, target: string): string | undefined {
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const parts = rel.split(sep);
  if (parts.some((part) => ignoredSegments.has(part))) return undefined;
  return parts.join("/");
}

/** Strips JS/TS line and block comments while preserving quoted strings and template literals. */
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const cur = source[i] ?? "";
        out += cur;
        if (cur === "\\" && i + 1 < source.length) {
          out += source[i + 1] ?? "";
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Extracts workspace-relative (`./...`, `../...`) static `import`/`export ... from`, side-effect
 * `import "..."`, and literal dynamic `import("...")` specifiers from a local JS/TS module source.
 */
export function scanLocalSpecifiers(source: string): readonly string[] {
  const cleaned = stripComments(source);
  const found = new Set<string>();
  const patterns = [
    /(?:^|[;\n\r{}])\s*(?:import|export)\b[^;='"`:]*?\bfrom\s*(["'])([^"']+)\1/gu,
    /(?:^|[;\n\r{}])\s*import\s*(["'])([^"']+)\1/gu,
    /\bimport\s*\(\s*(["'])([^"']+)\1\s*\)/gu,
  ];
  for (const pattern of patterns) {
    for (const match of cleaned.matchAll(pattern)) {
      const spec = match[2];
      if (spec !== undefined && isRelativeImport(spec)) found.add(spec);
    }
  }
  return [...found];
}

function stampOf(filePath: string): FileStamp {
  const info = statSync(filePath, { throwIfNoEntry: false });
  if (info?.isFile() !== true) return { exists: false, mtimeMs: 0, size: 0 };
  return { exists: true, mtimeMs: info.mtimeMs, size: info.size };
}

function sameStamp(a: FileStamp | undefined, b: FileStamp): boolean {
  return a?.exists === b.exists && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function isRegularFile(filePath: string): boolean {
  return statSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
}

function isDirectory(filePath: string): boolean {
  return statSync(filePath, { throwIfNoEntry: false })?.isDirectory() === true;
}

function readLocalSource(filePath: string): string | undefined {
  const ext = extname(filePath).toLowerCase();
  if (!scannableExtensions.has(ext)) return undefined;
  const info = statSync(filePath, { throwIfNoEntry: false });
  if (info?.isFile() !== true || info.size > maxScanBytes) return undefined;
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

export type HotReload = {
  /** Re-scans server cell imports, transitive local files, and directory watchers. */
  readonly refresh: () => void;
  /** Flushes any pending disk changes and ensures the live kernel holds the latest module versions. */
  readonly syncKernel: () => void;
  /** Stops all file watchers and cancels pending debounced flushes. */
  readonly close: () => void;
};

export type HotReloadOptions = {
  /** Quiet window after disk events before invalidating; defaults to 120 ms. */
  readonly debounceMs?: number;
};

/** Starts local server module hot-reload watching for `context`. */
export function createHotReload(
  context: SessionContext,
  options: HotReloadOptions = {},
): HotReload {
  const rawRoot = resolve(context.root);
  const realRoot = canonicalDir(context.root);
  const debounceMs = options.debounceMs ?? defaultDebounceMs;

  const watchers = new Map<string, FSWatcher>();
  const dirtyFiles = new Set<string>();
  const dirtyDirs = new Set<string>();

  let tracked = new Map<string, string>();
  let directCells = new Map<string, Set<CellId>>();
  let importers = new Map<string, Set<string>>();
  const stamps = new Map<string, FileStamp>();
  const versions = new Map<string, number>();
  const synced = new WeakMap<NodeKernel, number>();
  let revision = 0;
  let closed = false;

  const toWorkspaceModule = (candidate: string): ResolvedModule | undefined => {
    const rel = toSafeRelative(realRoot, candidate) ?? toSafeRelative(rawRoot, candidate);
    if (rel === undefined) return undefined;
    const exists = lstatSync(candidate, { throwIfNoEntry: false }) !== undefined;
    if (exists) {
      const real = realpathIfExists(candidate);
      if (real === undefined) return undefined;
      const realRel = toSafeRelative(realRoot, real);
      if (realRel === undefined) return undefined;
      return { rel: realRel, abs: real };
    }
    const parentReal = realpathIfExists(dirname(candidate));
    if (
      parentReal !== undefined &&
      parentReal !== realRoot &&
      toSafeRelative(realRoot, parentReal) === undefined
    ) {
      return undefined;
    }
    return { rel, abs: resolve(realRoot, rel) };
  };

  const isSafeWatchDir = (dir: string): boolean => {
    const inside =
      dir === realRoot ||
      dir === rawRoot ||
      toSafeRelative(realRoot, dir) !== undefined ||
      toSafeRelative(rawRoot, dir) !== undefined;
    if (!inside) return false;
    const real = realpathIfExists(dir);
    if (real === undefined) return false;
    return real === realRoot || toSafeRelative(realRoot, real) !== undefined;
  };

  const resolveLocalSpec = (fromDir: string, spec: string): ResolvedModule | undefined => {
    const clean = spec.split(/[?#]/u)[0] ?? "";
    if (!isRelativeImport(clean)) return undefined;
    const base = resolve(fromDir, clean);
    if (isRegularFile(base)) return toWorkspaceModule(base);
    if (base.endsWith(".js") && isRegularFile(`${base.slice(0, -3)}.ts`)) {
      return toWorkspaceModule(`${base.slice(0, -3)}.ts`);
    }
    if (base.endsWith(".mjs") && isRegularFile(`${base.slice(0, -4)}.mts`)) {
      return toWorkspaceModule(`${base.slice(0, -4)}.mts`);
    }
    for (const ext of localExtensions) {
      const withExt = `${base}${ext}`;
      if (isRegularFile(withExt)) return toWorkspaceModule(withExt);
    }
    if (isDirectory(base)) {
      for (const ext of [".ts", ".mts", ".js", ".mjs"] as const) {
        const indexPath = join(base, `index${ext}`);
        if (isRegularFile(indexPath)) return toWorkspaceModule(indexPath);
      }
    }
    const ext = extname(base).toLowerCase();
    if (localExtensions.some((known) => known === ext)) return toWorkspaceModule(base);
    return undefined;
  };

  const snapshotVersions = (): ModuleVersions => Object.fromEntries(versions);

  const pushVersions = (delta: ModuleVersions): void => {
    if (versions.size === 0) return;
    const live = context.kernel.live();
    if (live !== undefined && synced.get(live) === revision - 1 && Object.keys(delta).length > 0) {
      context.kernel.moduleVersions(delta);
      synced.set(live, revision);
      return;
    }
    context.kernel.moduleVersions(snapshotVersions());
    if (live !== undefined) synced.set(live, revision);
  };

  const syncWatchers = (neededDirs: ReadonlySet<string>): void => {
    for (const [dir, handle] of watchers) {
      if (!neededDirs.has(dir)) {
        handle.close();
        watchers.delete(dir);
      }
    }
    for (const dir of neededDirs) {
      if (watchers.has(dir)) continue;
      try {
        const handle = watch(dir, { persistent: false }, (_event, filename) => {
          if (closed) return;
          if (typeof filename === "string" && filename.length > 0) {
            const candidate = join(dir, filename);
            const rel = toSafeRelative(realRoot, candidate) ?? toSafeRelative(rawRoot, candidate);
            if (rel !== undefined && tracked.has(rel)) {
              dirtyFiles.add(rel);
              flush.ask();
            }
            return;
          }
          dirtyDirs.add(dir);
          flush.ask();
        });
        handle.on("error", () => {
          handle.close();
          watchers.delete(dir);
        });
        watchers.set(dir, handle);
      } catch {
        // Missing or unwritable directory: skipped until a later refresh finds it.
      }
    }
  };

  const refresh = (): void => {
    if (closed) return;
    const nextTracked = new Map<string, string>();
    const nextDirectCells = new Map<string, Set<CellId>>();
    const nextImporters = new Map<string, Set<string>>();
    const queue: ResolvedModule[] = [];

    const enqueue = (mod: ResolvedModule): void => {
      if (nextTracked.has(mod.rel) || nextTracked.size >= maxTrackedModules) return;
      nextTracked.set(mod.rel, mod.abs);
      if (!stamps.has(mod.rel)) stamps.set(mod.rel, stampOf(mod.abs));
      queue.push(mod);
    };

    for (const record of context.cells.list()) {
      if (record.type !== "server") continue;
      for (const spec of record.analysis.imports) {
        const resolved = resolveLocalSpec(realRoot, spec);
        if (resolved === undefined) continue;
        enqueue(resolved);
        let cells = nextDirectCells.get(resolved.rel);
        if (cells === undefined) {
          cells = new Set();
          nextDirectCells.set(resolved.rel, cells);
        }
        cells.add(record.id);
      }
    }

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const source = readLocalSource(current.abs);
      if (source === undefined) continue;
      const dir = dirname(current.abs);
      for (const spec of scanLocalSpecifiers(source)) {
        const dep = resolveLocalSpec(dir, spec);
        if (dep === undefined) continue;
        enqueue(dep);
        if (dep.rel === current.rel) continue;
        let parents = nextImporters.get(dep.rel);
        if (parents === undefined) {
          parents = new Set();
          nextImporters.set(dep.rel, parents);
        }
        parents.add(current.rel);
      }
    }

    tracked = nextTracked;
    directCells = nextDirectCells;
    importers = nextImporters;
    for (const rel of [...stamps.keys()]) {
      if (!tracked.has(rel)) stamps.delete(rel);
    }

    const neededDirs = new Set<string>();
    for (const abs of tracked.values()) {
      const dir = dirname(abs);
      if (isSafeWatchDir(dir)) neededDirs.add(dir);
    }
    syncWatchers(neededDirs);
  };

  const invalidate = (changedRels: readonly string[], markStale: boolean): void => {
    const affectedModules = new Set<string>();
    const queue = [...changedRels];
    for (const rel of queue) affectedModules.add(rel);
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const parents = importers.get(current);
      if (parents === undefined) continue;
      for (const parent of parents) {
        if (affectedModules.has(parent)) continue;
        affectedModules.add(parent);
        queue.push(parent);
      }
    }
    if (affectedModules.size === 0) return;

    const delta: Record<string, number> = {};
    for (const rel of affectedModules) {
      const abs = tracked.get(rel);
      if (abs !== undefined) stamps.set(rel, stampOf(abs));
      const next = (versions.get(rel) ?? 0) + 1;
      versions.set(rel, next);
      delta[rel] = next;
    }
    revision += 1;
    pushVersions(delta);

    if (markStale) {
      const affectedCells = new Set<CellId>();
      for (const rel of affectedModules) {
        const cells = directCells.get(rel);
        if (cells === undefined) continue;
        for (const id of cells) affectedCells.add(id);
      }
      if (affectedCells.size > 0) {
        let stale: StaleMap = context.cells.stale();
        const graph = context.cells.graph();
        for (const cell of affectedCells) {
          stale = { ...afterEdit(graph, stale, cell), [cell]: true };
        }
        restale(context, stale);
      }
    }

    refresh();
  };

  const collectDirty = (checkStats: boolean): string[] => {
    const changed = new Set<string>(dirtyFiles);
    dirtyFiles.clear();
    const dirs = [...dirtyDirs];
    dirtyDirs.clear();
    for (const dir of dirs) {
      const inDir: string[] = [];
      let matchedByStat = false;
      for (const [rel, abs] of tracked) {
        if (dirname(abs) !== dir) continue;
        inDir.push(rel);
        const now = stampOf(abs);
        if (!sameStamp(stamps.get(rel), now)) {
          changed.add(rel);
          matchedByStat = true;
        }
      }
      if (!matchedByStat) {
        for (const rel of inDir) changed.add(rel);
      }
    }
    if (checkStats) {
      for (const [rel, abs] of tracked) {
        if (changed.has(rel)) continue;
        if (!sameStamp(stamps.get(rel), stampOf(abs))) changed.add(rel);
      }
    }
    return [...changed];
  };

  const flush = debounced(() => {
    if (closed) return Promise.resolve();
    const changed = collectDirty(false);
    if (changed.length > 0) invalidate(changed, true);
    return Promise.resolve();
  }, debounceMs);

  const syncKernel = (): void => {
    if (closed) return;
    const changed = collectDirty(true);
    if (changed.length > 0) {
      invalidate(changed, false);
      return;
    }
    if (versions.size === 0) return;
    const live = context.kernel.live();
    if (live !== undefined && synced.get(live) !== revision) {
      context.kernel.moduleVersions(snapshotVersions());
      synced.set(live, revision);
    }
  };

  refresh();
  return {
    refresh,
    syncKernel,
    close: () => {
      closed = true;
      flush.close();
      for (const handle of watchers.values()) handle.close();
      watchers.clear();
    },
  };
}
