// Client imports: the URL a specifier loads from, and the loader behind `__scope.__import`.
import { JsnbError } from "@jsnb/core";
import { z } from "zod";

const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const isRelative = (specifier: string): boolean =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../");

/**
 * The client import rule: a URL (`https:`, `data:`, `blob:` …) or a path from the root is used as it is; a relative
 * specifier travels as one escaped path segment under `/npm/` (no dot segment for the URL parser to collapse, and never
 * a package, since npm names cannot start with a dot); anything else is a package spec, `/npm/<spec>`.
 */
export function importUrl(specifier: string): string {
  if (scheme.test(specifier) || specifier.startsWith("/")) return specifier;
  if (isRelative(specifier)) return `/npm/${encodeURIComponent(specifier)}`;
  return `/npm/${specifier}`;
}

let asked = 0;

/**
 * A workspace module is asked for at its latest version, under a URL of its own each time: the daemon answers with a
 * line re-exporting the module under its version, which changes only once a file it reaches changed, so an edited file
 * loads anew when the cell runs again and an unchanged one keeps its instance.
 */
const latest = (url: string): string => {
  if (!url.startsWith("/npm/.")) return url;
  asked += 1;
  return `${url}?latest=${String(asked)}`;
};

const WireError = z.object({
  error: z.object({
    message: z.string(),
    data: z
      .object({ name: z.string(), data: z.record(z.string(), z.unknown()).optional() })
      .optional(),
  }),
});

/**
 * Why the daemon could not make the module at `url`, which the browser's failure of the import leaves out: the error
 * its answer carries (a build that failed, with its file, line and column; a package that is not installed).
 */
async function failureOf(url: string): Promise<JsnbError | undefined> {
  if (!url.startsWith("/npm/")) return undefined;
  try {
    const response = await fetch(url);
    if (response.ok) return undefined;
    const { error } = WireError.parse(await response.json());
    return new JsnbError({
      name: error.data?.name ?? "NpmModuleFailed",
      message: error.message,
      data: error.data?.data ?? {},
    });
  } catch {
    return undefined; // no answer, or a bare one: the browser's own error stands
  }
}

/** Loads a module by URL: the daemon bundles packages and serves relative files at `/npm/`. */
export async function loadModule(url: string): Promise<unknown> {
  const target = latest(url);
  try {
    const loaded: unknown = await import(/* @vite-ignore */ target);
    return loaded;
  } catch (error) {
    throw (await failureOf(target)) ?? error;
  }
}
