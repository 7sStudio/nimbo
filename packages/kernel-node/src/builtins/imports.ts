// `__import` and `require`: a relative or absolute path resolves from the workspace folder
// and is cache-busted by its module version stamp (`?nimbo_v=<n>`) or mtime so an edited file
// reloads; a file: URL imports as it is unless explicitly invalidated; every other specifier goes
// through the workspace loader, so packages resolve from the workspace's node_modules and load
// once. A `.vue` file is the page's alone (the daemon compiles it for client cells): its import
// fails with ClientOnlyModule.
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ClientOnlyModule, LoaderInvalid } from "./errors.js";
import type { ModuleVersionReader } from "./moduleVersions.js";

export type ImportOptions = {
  /** The workspace folder (the kernel's cwd). */
  readonly workspace: string;
  /** The kernel's own `import()`, so the loader and files load in the kernel's realm. */
  readonly load: (url: string) => Promise<unknown>;
  /** Optional version stamps for workspace-local module cache-busting. */
  readonly moduleVersions?: ModuleVersionReader;
};

type Load = (specifier: string, version?: number) => Promise<unknown>;

const isLoad = (value: unknown): value is Load => typeof value === "function";

const isPath = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../") ||
  specifier.startsWith("/");

/** The modification time of `path`, or undefined when there is no file (Node then reports the import itself). */
function mtimeOf(path: string): number | undefined {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs;
}

/** The URL a path specifier imports: the workspace file, with `?nimbo_v=<n>` when invalidated or `?v=<mtime>` when it exists. */
export function pathUrl(
  workspace: string,
  specifier: string,
  moduleVersions?: ModuleVersionReader,
): string {
  const path = resolve(workspace, specifier);
  const url = pathToFileURL(path).href;
  const version = moduleVersions?.versionOf(path);
  if (version !== undefined) return `${url}?nimbo_v=${String(version)}`;
  const mtime = mtimeOf(path);
  return mtime === undefined ? url : `${url}?v=${String(mtime)}`;
}

function versionedFileUrl(specifier: string, moduleVersions?: ModuleVersionReader): string {
  if (moduleVersions === undefined) return specifier;
  const query = specifier.indexOf("?");
  const base = query === -1 ? specifier : specifier.slice(0, query);
  let filePath: string;
  try {
    filePath = fileURLToPath(base);
  } catch {
    return specifier;
  }
  const version = moduleVersions.versionOf(filePath);
  return version === undefined ? specifier : `${base}?nimbo_v=${String(version)}`;
}

/** `__scope.__import(specifier)`. */
export function createImport(options: ImportOptions): (specifier: string) => Promise<unknown> {
  const loaderPath = join(options.workspace, ".nimbo", "loader.mjs");
  let loader: Load | undefined;
  const loadLoader = async (): Promise<Load> => {
    const module: unknown = await options.load(pathToFileURL(loaderPath).href);
    const load: unknown =
      typeof module === "object" && module !== null ? Reflect.get(module, "load") : undefined;
    if (!isLoad(load)) throw new LoaderInvalid({ path: loaderPath });
    return load;
  };
  return async (specifier) => {
    if (/\.(?:vue|css)(?:[?#]|$)/i.test(specifier)) throw new ClientOnlyModule({ spec: specifier });
    if (isPath(specifier)) {
      return options.load(pathUrl(options.workspace, specifier, options.moduleVersions));
    }
    if (specifier.startsWith("file:")) {
      return options.load(versionedFileUrl(specifier, options.moduleVersions));
    }
    // Kept once loaded; until then every import asks again (Node caches the module), so a load that failed, or that an
    // interrupt cut short and left pending, leaves nothing behind for the next import to wait on.
    const load = loader ?? (await loadLoader());
    loader = load;
    return load(specifier);
  };
}

/** `require` for CommonJS packages, resolved from the workspace's package.json. */
export function createWorkspaceRequire(workspace: string): NodeJS.Require {
  return createRequire(join(workspace, "package.json"));
}
