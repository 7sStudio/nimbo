// Synchronous Node module.registerHooks for workspace hot-reload: appends `?nimbo_v=<n>` (when
// explicitly invalidated) or `?v=<mtime>` to transitive local workspace imports (`./...`, `../...`,
// `#...`) outside node_modules and .nimbo so editing any local helper module takes effect on the
// next cell re-run without restarting the kernel.
import { realpathSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ModuleVersionReader } from "./moduleVersions.js";
import { isWorkspaceModulePath } from "./moduleVersions.js";

const isLocalSpec = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../") ||
  specifier.startsWith("#");

const stripQuery = (url: string): string => {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
};

function pathFromFileUrl(url: string): string | undefined {
  if (!url.startsWith("file://")) return undefined;
  try {
    return fileURLToPath(stripQuery(url));
  } catch {
    return undefined;
  }
}

/** Computes the cache-busted URL for a resolved `file:` URL inside `workspace`, or returns `url` unchanged. */
export function cacheBustedUrl(
  workspace: string,
  url: string,
  moduleVersions?: ModuleVersionReader,
): string {
  const filePath = pathFromFileUrl(url);
  if (filePath === undefined) return url;
  if (!isWorkspaceModulePath(workspace, filePath)) return url;
  const base = stripQuery(url);
  const version = moduleVersions?.versionOf(filePath);
  if (version !== undefined) return `${base}?nimbo_v=${String(version)}`;
  const mtime = statSync(filePath, { throwIfNoEntry: false })?.mtimeMs;
  return mtime === undefined ? url : `${base}?v=${String(mtime)}`;
}

function canonicalPath(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

/** Registers synchronous ESM resolve hooks for transitive workspace hot-reload; returns an unregister handle. */
export function registerWorkspaceHooks(
  workspace: string,
  moduleVersions?: ModuleVersionReader,
): { readonly deregister: () => void } {
  const rawRoot = resolve(workspace);
  const root = canonicalPath(workspace);
  const rawLoaderPath = join(rawRoot, ".nimbo", "loader.mjs");
  const realLoaderPath = join(root, ".nimbo", "loader.mjs");
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (!isLocalSpec(specifier) || context.parentURL === undefined) {
        return resolved;
      }
      const parentPath = pathFromFileUrl(context.parentURL);
      if (parentPath === undefined) return resolved;
      const parentIsWorkspace = isWorkspaceModulePath(rawRoot, parentPath);
      const canonicalParent = canonicalPath(parentPath);
      const parentIsLoader =
        canonicalParent === realLoaderPath || resolve(parentPath) === rawLoaderPath;
      if (!parentIsWorkspace && !parentIsLoader) return resolved;
      const resolvedPath = pathFromFileUrl(resolved.url);
      if (resolvedPath !== undefined && parentIsWorkspace) {
        moduleVersions?.recordImport(parentPath, resolvedPath);
      }
      const busted = cacheBustedUrl(rawRoot, resolved.url, moduleVersions);
      return busted === resolved.url ? resolved : { ...resolved, url: busted };
    },
  });
  return {
    deregister: () => {
      hooks.deregister();
    },
  };
}
