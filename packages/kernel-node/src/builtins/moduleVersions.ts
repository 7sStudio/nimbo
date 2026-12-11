// Tracks workspace-local module version stamps and runtime import edges inside a kernel process so
// cache-busted `?nimbo_v=<n>` URLs reload both directly and transitively invalidated local files
// without restarting the kernel. Paths outside the workspace, symlinks escaping it, `node_modules`,
// and `.nimbo` are ignored.
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const ignoredSegments = new Set(["node_modules", ".nimbo"]);

function canonicalDir(dir: string): string {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function toPosixRelative(root: string, target: string): string | undefined {
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  const parts = rel.split(sep);
  if (parts.some((part) => ignoredSegments.has(part))) return undefined;
  return parts.join("/");
}

function realpathIfExists(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Resolves `input` (relative to `workspace` or absolute) into a canonical workspace-relative POSIX
 * path, or `undefined` when it lies outside the workspace, escapes via a symlink, or sits under
 * `node_modules` / `.nimbo`.
 */
function normalizeWorkspaceModule(
  workspace: string,
  input: string,
  realRoot = canonicalDir(workspace),
  rawRoot = resolve(workspace),
): string | undefined {
  const clean = input.split(/[?#]/u)[0] ?? "";
  if (clean === "") return undefined;
  const abs = isAbsolute(clean) ? resolve(clean) : resolve(realRoot, clean);
  const rel = toPosixRelative(realRoot, abs) ?? toPosixRelative(rawRoot, abs);
  if (rel === undefined) return undefined;
  const realTarget = realpathIfExists(abs);
  if (realTarget !== undefined) {
    const realRel = toPosixRelative(realRoot, realTarget);
    if (realRel === undefined) return undefined;
    return realRel;
  }
  return rel;
}

/** True when `filePath` names a local module inside `workspace` (not escaping via symlink, not `node_modules` or `.nimbo`). */
export function isWorkspaceModulePath(workspace: string, filePath: string): boolean {
  return normalizeWorkspaceModule(workspace, filePath) !== undefined;
}

export type ModuleVersionReader = {
  /** The current explicit version stamp for `filePath`, or `undefined` when never invalidated. */
  readonly versionOf: (filePath: string) => number | undefined;
  /** Records that `parentPath` imported `childPath` so invalidating the child also bumps its importers. */
  readonly recordImport: (parentPath: string, childPath: string) => void;
};

export type ModuleVersionStore = ModuleVersionReader & {
  /** Applies monotonic version updates (workspace-relative or absolute paths) and bumps runtime importers. */
  readonly apply: (updates: Readonly<Record<string, number>>) => void;
};

/** Creates a version store for workspace-local modules in `workspace`. */
export function createModuleVersions(workspace: string): ModuleVersionStore {
  const rawRoot = resolve(workspace);
  const realRoot = canonicalDir(workspace);
  const versions = new Map<string, number>();
  const importers = new Map<string, Set<string>>();

  const keyOf = (filePath: string): string | undefined =>
    normalizeWorkspaceModule(workspace, filePath, realRoot, rawRoot);

  return {
    versionOf: (filePath) => {
      const key = keyOf(filePath);
      return key === undefined ? undefined : versions.get(key);
    },
    recordImport: (parentPath, childPath) => {
      const parent = keyOf(parentPath);
      const child = keyOf(childPath);
      if (parent === undefined || child === undefined || parent === child) return;
      let set = importers.get(child);
      if (set === undefined) {
        set = new Set();
        importers.set(child, set);
      }
      set.add(parent);
    },
    apply: (updates) => {
      const explicitlyBumped = new Set<string>();
      const queue: string[] = [];
      for (const [rawPath, version] of Object.entries(updates)) {
        if (!Number.isInteger(version) || version <= 0) continue;
        const key = keyOf(rawPath);
        if (key === undefined) continue;
        const current = versions.get(key) ?? 0;
        if (version > current) {
          versions.set(key, version);
          explicitlyBumped.add(key);
          queue.push(key);
        }
      }
      const visited = new Set<string>(queue);
      while (queue.length > 0) {
        const current = queue.shift();
        if (current === undefined) break;
        const parents = importers.get(current);
        if (parents === undefined) continue;
        for (const parent of parents) {
          if (visited.has(parent)) continue;
          visited.add(parent);
          if (!explicitlyBumped.has(parent)) {
            versions.set(parent, (versions.get(parent) ?? 0) + 1);
          }
          queue.push(parent);
        }
      }
    },
  };
}
