// Watches relative workspace modules (`./...`, `../...`) imported by server cells so editing a
// local helper marks the importing server cells (and their downstream dependents) stale immediately.
import type { FSWatcher } from "node:fs";
import { watch } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { CellId } from "@jsnb/core";
import { afterEdit } from "@jsnb/core";

import { debounced } from "../../files/debounced.js";
import type { SessionContext } from "./context.js";
import { restale } from "./edits.js";

const isRelativeImport = (specifier: string): boolean =>
  specifier.startsWith("./") || specifier.startsWith("../");

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(sep).includes("node_modules");
}

export type ModuleWatch = {
  /** Re-syncs watched directories from the session's current server cells. */
  readonly refresh: () => void;
  readonly close: () => void;
};

/** Watches parent directories of workspace files imported by server cells in `context`. */
export function watchLocalModules(context: SessionContext): ModuleWatch {
  const watchers = new Map<string, FSWatcher>();
  const dirtyDirs = new Set<string>();

  const flush = debounced(() => {
    const dirs = [...dirtyDirs];
    dirtyDirs.clear();
    if (dirs.length === 0) return Promise.resolve();
    const affected: CellId[] = [];
    for (const record of context.cells.list()) {
      if (record.type !== "server") continue;
      const matches = record.analysis.imports.some((spec) => {
        if (!isRelativeImport(spec)) return false;
        const target = resolve(context.root, spec);
        return dirs.some((dir) => dirname(target) === dir || target.startsWith(`${dir}${sep}`));
      });
      if (matches) affected.push(record.id);
    }
    if (affected.length === 0) return Promise.resolve();
    let stale = context.cells.stale();
    const graph = context.cells.graph();
    for (const cell of affected) stale = afterEdit(graph, stale, cell);
    restale(context, stale);
    return Promise.resolve();
  }, 150);

  const refresh = (): void => {
    const needed = new Set<string>();
    for (const record of context.cells.list()) {
      if (record.type !== "server") continue;
      for (const spec of record.analysis.imports) {
        if (!isRelativeImport(spec)) continue;
        const target = resolve(context.root, spec);
        if (!isInsideRoot(context.root, target)) continue;
        const dir = dirname(target);
        if (isInsideRoot(context.root, dir) || dir === context.root) needed.add(dir);
      }
    }
    for (const [dir, handle] of watchers) {
      if (!needed.has(dir)) {
        handle.close();
        watchers.delete(dir);
      }
    }
    for (const dir of needed) {
      if (watchers.has(dir)) continue;
      try {
        const handle = watch(dir, { persistent: false }, () => {
          dirtyDirs.add(dir);
          flush.ask();
        });
        handle.on("error", () => {
          handle.close();
          watchers.delete(dir);
        });
        watchers.set(dir, handle);
      } catch {
        // missing or unwritable directory: ignored until it exists
      }
    }
  };

  refresh();
  return {
    refresh,
    close: () => {
      flush.close();
      for (const handle of watchers.values()) handle.close();
      watchers.clear();
    },
  };
}
