// A package's files that are no module, served as they are under the package's URL, with the same path rule as
// its modules: what a module loads relative to its own URL (WASM, a data file, a font, an image, a style sheet), or a
// file an exact key of its `exports` names (`pkg/style.css`). The subpath's segments passed the rule already (spec.ts);
// its file must be a regular file whose real path lies inside the package's real folder with no hidden segment below
// it, opened without following a link. A linked package (the workspace's own) serves only the kinds of file a page
// loads as assets, never data or text. A subpath of any other kind (module source, JSON, no extension) is a module.
import type { FileHandle } from "node:fs/promises";
import { constants, open, realpath } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

import { z } from "zod";

import { readRegularFile } from "../regularFile.js";
import { parsedJson } from "./inputs.js";
import { targetOf } from "./packageFields.js";
import { isLinkedPackage } from "./spec.js";

/** The types of the files a page loads as assets, which a linked package serves too. */
const assetTypes: Readonly<Record<string, string>> = {
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".data": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".onnx": "application/octet-stream",
};

/** Other types a registry package's files are served with. */
const otherTypes: Readonly<Record<string, string>> = {
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".xml": "application/xml",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".tar": "application/x-tar",
  ".zip": "application/zip",
};

/** A file far larger than any asset a page loads is refused (onnxruntime-web's largest WASM is about 25 MB). */
const maxAssetBytes = 1024 * 1024 * 1024;

/** An asset to send: its open file (the caller closes it), its type, size and a tag of its identity. */
export type Asset = {
  readonly handle: FileHandle;
  readonly type: string;
  readonly size: number;
  readonly etag: string;
};

/**
 * Whether `subpath` names a file served as it is rather than bundled: one of the known kinds of file above. Any other
 * (module source, JSON, a subpath with no extension or one no asset has) is a module, as before.
 */
export const isAssetPath = (subpath: string): boolean => {
  const extension = extname(subpath).toLowerCase();
  return Object.hasOwn(assetTypes, extension) || Object.hasOwn(otherTypes, extension);
};

/** The type of the file `path` of the package whose real folder is `folder`; undefined when it is not served. */
function typeOf(folder: string, path: string): string | undefined {
  const extension = extname(path).toLowerCase();
  const asset = assetTypes[extension];
  return isLinkedPackage(folder) ? asset : (asset ?? otherTypes[extension]);
}

const Exports = z.looseObject({
  exports: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

/** The real path of the file the exact `exports` key `./<subpath>` names under the page's conditions, if any. */
async function exportedFile(folder: string, subpath: string): Promise<string | undefined> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const map =
    read.kind === "read" ? Exports.safeParse(parsedJson(read.text)).data?.exports : undefined;
  const key = `./${subpath}`;
  let target: string | undefined;
  try {
    target =
      map !== undefined && Object.hasOwn(map, key) ? targetOf(map[key], conditions) : undefined;
  } catch {
    return undefined; // conditions nested past the bound: no file
  }
  if (typeof target !== "string" || !target.startsWith("./")) return undefined;
  return realpath(join(folder, target)).catch(() => undefined);
}

/** The conditions of the page's import, with the one style sheets are exported under. */
const conditions = ["browser", "import", "module", "style", "default"];

const opened = async (path: string): Promise<FileHandle | undefined> =>
  open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(
    () => undefined, // gone meanwhile, or a link put in its place: nothing
  );

/**
 * The asset `subpath` (`/`-separated, its segments passed the rule) of the package whose real folder is `folder`;
 * undefined when nothing the rule serves is there.
 */
export async function packageAsset(folder: string, subpath: string): Promise<Asset | undefined> {
  const real =
    (await realpath(join(folder, ...subpath.split("/"))).catch(() => undefined)) ??
    (await exportedFile(folder, subpath));
  if (!real?.startsWith(`${folder}${sep}`)) return undefined;
  const type = typeOf(folder, real); // the file's own kind: an `exports` key may name a file of another
  const hidden = relative(folder, real)
    .split(sep)
    .some((segment) => segment.startsWith("."));
  if (type === undefined || hidden) return undefined;
  const handle = await opened(real);
  if (handle === undefined) return undefined;
  const stats = await handle.stat().catch(() => undefined);
  if (stats?.isFile() !== true || stats.size > maxAssetBytes) {
    await handle.close();
    return undefined;
  }
  const etag = `"${stats.ino.toString(36)}-${stats.size.toString(36)}-${Math.trunc(stats.mtimeMs).toString(36)}"`;
  return { handle, type, size: stats.size, etag };
}
