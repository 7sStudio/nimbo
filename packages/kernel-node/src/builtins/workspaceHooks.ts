// Synchronous Node module.registerHooks for workspace hot-reload: appends `?v=<mtime>` to
// transitive relative workspace imports (`./...`, `../...`) outside node_modules so editing any
// local helper module takes effect on the next cell re-run without restarting the kernel.
import { statSync } from "node:fs";
import { registerHooks } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const isRelativeSpec = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../");

const isInsideWorkspace = (workspace: string, filePath: string): boolean => {
  const rel = relative(workspace, filePath);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(sep).includes("node_modules");
};

const stripQuery = (url: string): string => {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
};

/** Computes the cache-busted URL for a resolved `file:` URL inside `workspace`, or returns `url` unchanged. */
export function cacheBustedUrl(workspace: string, url: string): string {
  if (!url.startsWith("file://")) return url;
  const base = stripQuery(url);
  let filePath: string;
  try {
    filePath = fileURLToPath(base);
  } catch {
    return url;
  }
  if (!isInsideWorkspace(workspace, filePath)) return url;
  const mtime = statSync(filePath, { throwIfNoEntry: false })?.mtimeMs;
  return mtime === undefined ? url : `${base}?v=${String(mtime)}`;
}

/** Registers synchronous ESM resolve hooks for transitive workspace hot-reload; returns an unregister handle. */
export function registerWorkspaceHooks(workspace: string): { readonly deregister: () => void } {
  const root = resolve(workspace);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (!isRelativeSpec(specifier) || !context.parentURL?.startsWith("file://")) {
        return resolved;
      }
      let parentPath: string;
      try {
        parentPath = fileURLToPath(stripQuery(context.parentURL));
      } catch {
        return resolved;
      }
      if (!isInsideWorkspace(root, parentPath)) return resolved;
      const busted = cacheBustedUrl(root, resolved.url);
      return busted === resolved.url ? resolved : { ...resolved, url: busted };
    },
  });
  return {
    deregister: () => {
      hooks.deregister();
    },
  };
}
