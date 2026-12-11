// Package & workspace resolution for /npm/: spec parsing, path-rule enforcement, Node-style package
// lookup, package.json `browser`/`imports`/`exports` handling, relative import resolution,
// case-spelling validation, static package assets, and input file identities.
import type { FileHandle } from "node:fs/promises";
import { constants, open, readdir, realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import { z } from "zod";

import { versionAt } from "../packages/manifest.js";
import { readRegularFile } from "../regularFile.js";

// --- Input identities & safe JSON parsing ---

const Input = z.object({ path: z.string(), size: z.number(), mtimeMs: z.number() });
export type Identity = z.infer<typeof Input>;

const maxInputsBytes = 4 * 1024 * 1024;

/** JSON text, parsed; undefined when it is not valid JSON. */
export const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The file at `path` as it is now; undefined when it is gone. */
export async function identityOf(path: string): Promise<Identity | undefined> {
  const stats = await stat(path).catch(() => undefined);
  return stats === undefined ? undefined : { path, size: stats.size, mtimeMs: stats.mtimeMs };
}

/** The record of a bundle's inputs, as the cache keeps it. */
export const recordText = (identities: readonly Identity[]): string =>
  `${JSON.stringify(identities)}\n`;

/** Whether every file `identities` names is as it was; false for none. */
export async function identitiesHold(identities: readonly Identity[]): Promise<boolean> {
  if (identities.length === 0) return false;
  const now = await Promise.all(identities.map((input) => identityOf(input.path)));
  return identities.every((input, at) => {
    const current = now[at];
    return current?.size === input.size && current.mtimeMs === input.mtimeMs;
  });
}

/** Whether every file the record at `recordPath` names is as it was; false when missing or unreadable. */
export async function inputsUnchanged(recordPath: string): Promise<boolean> {
  const read = await readRegularFile(recordPath, maxInputsBytes, { follow: false });
  if (read.kind !== "read") return false;
  const recorded = z.array(Input).safeParse(parsedJson(read.text));
  return recorded.success && identitiesHold(recorded.data);
}

// --- /npm/ spec parsing & path rules ---

type Named = {
  readonly name: string;
  readonly subpath: string;
  /** The chunk `<hash>` of `<name>/.chunks/<hash>.js`, whose subpath is then `""`. */
  readonly chunk?: string;
};

export type NpmSpec =
  | { readonly kind: "relative"; readonly path: string }
  | ({ readonly kind: "package" } & Named)
  | ({ readonly kind: "resolved"; readonly key: string } & Named);

const moduleExtensions: ReadonlySet<string> = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".vue",
  ".css",
]);

const chunkName = /^([A-Z0-9]{8})\.js$/;
const packageName = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[A-Za-z0-9-~][A-Za-z0-9-._~]*$/;

function segmentsOf(rest: string): string[] | undefined {
  try {
    return rest.split("/").map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined;
  }
}

const isRefused = (segment: string): boolean =>
  segment === "" ||
  segment === "." ||
  segment === ".." ||
  segment.includes("/") ||
  segment.includes("\\") ||
  segment.includes("\0");

const isModulePath = (below: string): boolean => {
  const segments = below.split("/");
  return (
    segments.every((segment) => !isRefused(segment) && !segment.startsWith(".")) &&
    moduleExtensions.has(extname(below).toLowerCase())
  );
};

/** Whether the absolute `path` (a real path) is a module of the workspace `root` (its real path) by the rule. */
export const isWorkspaceModule = (root: string, path: string): boolean =>
  path.startsWith(`${root}${sep}`) && isModulePath(relative(root, path).split(sep).join("/"));

/** Whether `segment` is a plain name: not empty, `.` or `..`, no separator or NUL, and not hidden. */
export const isPlainSegment = (segment: string): boolean =>
  !isRefused(segment) && !segment.startsWith(".");

/** Whether `path` is absolute and normalised with no empty, `.`, `..`, backslash, or NUL segments. */
export const isNormalAbsolute = (path: string): boolean =>
  isAbsolute(path) &&
  path
    .slice(parse(path).root.length)
    .split(sep)
    .every((segment) => !isRefused(segment));

/** Whether `path` is the workspace `root` or below it with no segment the rule refuses or hides. */
export const isWorkspacePath = (root: string, path: string): boolean =>
  path === root ||
  (path.startsWith(`${root}${sep}`) &&
    relative(root, path)
      .split(sep)
      .every((segment) => !isRefused(segment) && !segment.startsWith(".")));

function relativeSpec(segments: readonly string[]): NpmSpec | undefined {
  const [first = ""] = segments;
  const below = first.slice("./".length);
  return segments.length === 1 && first.startsWith("./") && isModulePath(below)
    ? { kind: "relative", path: below }
    : undefined;
}

const withoutTrailingSlash = (segments: readonly string[]): readonly string[] =>
  segments.length === (segments[0]?.startsWith("@") ? 3 : 2) && segments.at(-1) === ""
    ? segments.slice(0, -1)
    : segments;

const chunkIn = (subpath: readonly string[]): string | undefined =>
  subpath.length === 2 && subpath[0] === ".chunks"
    ? chunkName.exec(subpath[1] ?? "")?.[1]
    : undefined;

function namedOf(segments: readonly string[]): Named | undefined {
  const [first = ""] = segments;
  const scoped = first.startsWith("@");
  const name = scoped ? segments.slice(0, 2).join("/") : first;
  if (!packageName.test(name)) return undefined;
  const subpath = segments.slice(scoped ? 2 : 1);
  const chunk = chunkIn(subpath);
  if (chunk !== undefined) return { name, subpath: "", chunk };
  if (subpath.some((segment) => segment.startsWith("."))) return undefined;
  return { name, subpath: subpath.join("/") };
}

/** The package a bare import names (`ms`, `@scope/pkg/sub`), as written in a module; undefined when none. */
export const packageSpecOf = (spec: string): Named | undefined => {
  const segments = withoutTrailingSlash(spec.split("/"));
  const named = segments.some(isRefused) ? undefined : namedOf(segments);
  return named?.chunk === undefined ? named : undefined;
};

function pathSegmentsOf(rest: string): readonly string[] | undefined {
  const decoded = segmentsOf(rest);
  return decoded && (decoded[0] === "_" ? decoded : withoutTrailingSlash(decoded));
}

/** The spec a path below /npm/ names; undefined when the path rule refuses it or it names nothing. */
export function parseNpmSpec(rest: string): NpmSpec | undefined {
  const segments = pathSegmentsOf(rest);
  if (!segments) return undefined;
  const [first = "", key = "", ...named] = segments;
  if (first.startsWith(".")) return relativeSpec(segments);
  if (segments.some(isRefused)) return undefined;
  if (first !== "_") {
    const pkg = namedOf(segments);
    return pkg && { kind: "package", ...pkg };
  }
  const pkg = /^[0-9a-f]{16}$/.test(key) ? namedOf(named) : undefined;
  return pkg && { kind: "resolved", key, ...pkg };
}

const isHidden = (below: string): boolean =>
  below.split(sep).some((segment) => segment.startsWith("."));

/** Whether a package whose real folder is `folder` is linked (outside every `node_modules`). */
export const isLinkedPackage = (folder: string): boolean =>
  !folder.split(sep).includes("node_modules");

/** Whether a package's bundle may hold the file at the real path `path`. */
export const packageFileAllowed = (folder: string, path: string): boolean => {
  const below = relative(folder, path);
  return !isHidden(below) && (!isLinkedPackage(folder) || isModulePath(below.split(sep).join("/")));
};

// --- Node-style package lookup ---

export type FoundPackage = {
  /** The package's real folder. */
  readonly folder: string;
  /** The folder whose node_modules held it: a bare import of its name from there resolves to it. */
  readonly lookup: string;
  readonly version: string;
};

function lookupsFrom(from: string): string[] {
  const lookups: string[] = [];
  let dir = from;
  while (dirname(dir) !== dir) {
    if (basename(dir) !== "node_modules") lookups.push(dir);
    dir = dirname(dir);
  }
  lookups.push(dir);
  return lookups;
}

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

type Probe =
  | { readonly kind: "none" }
  | { readonly kind: "broken" }
  | { readonly kind: "found"; readonly folder: string; readonly version: string };

export type Lookups = {
  readonly probes: Map<string, Promise<Probe>>;
  readonly modules: Map<string, Promise<boolean>>;
};

export const createLookups = (): Lookups => ({ probes: new Map(), modules: new Map() });

const holdsModules = (lookup: string, lookups: Lookups): Promise<boolean> => {
  const key = join(lookup, "node_modules");
  const held = lookups.modules.get(key) ?? isFolder(key);
  lookups.modules.set(key, held);
  return held;
};

async function probe(candidate: string): Promise<Probe> {
  if (!(await isFolder(candidate))) return { kind: "none" };
  const version = await versionAt(candidate);
  if (version === undefined) return { kind: "broken" };
  return { kind: "found", folder: await realpath(candidate), version };
}

/** Finds package `name` as Node does from `from` (walking up `node_modules` without NODE_PATH). */
export async function findPackage(
  name: string,
  from: string,
  lookups?: Lookups,
): Promise<FoundPackage | undefined> {
  for (const lookup of lookupsFrom(from)) {
    if (lookups !== undefined && !(await holdsModules(lookup, lookups))) continue;
    const candidate = join(lookup, "node_modules", ...name.split("/"));
    const held = lookups?.probes.get(candidate) ?? probe(candidate);
    lookups?.probes.set(candidate, held);
    const found = await held;
    if (found.kind === "none") continue;
    return found.kind === "found"
      ? { folder: found.folder, lookup, version: found.version }
      : undefined;
  }
  return undefined;
}

// --- package.json `browser`, `imports`, and `exports` resolution ---

const Fields = z.looseObject({
  browser: z
    .union([z.string(), z.record(z.string(), z.union([z.string(), z.literal(false)]))])
    .optional(),
  imports: z.record(z.string(), z.unknown()).optional(),
});
type Fields = z.infer<typeof Fields>;

export type Decided =
  { readonly kind: "esbuild" } | { readonly kind: "bare"; readonly spec: string };

export type FieldsRead = Map<string, Fields | undefined>;

const esbuildDecision: Decided = { kind: "esbuild" };

async function fieldsIn(folder: string, read: FieldsRead) {
  if (!read.has(folder)) {
    const text = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
    read.set(
      folder,
      text.kind === "read" ? (Fields.safeParse(parsedJson(text.text)).data ?? {}) : undefined,
    );
  }
  return read.get(folder);
}

type BrowserMap = Readonly<Record<string, string | false>>;

async function scopesAbove(from: string, read: FieldsRead) {
  let nearest: Fields | undefined;
  for (let folder = from; ; folder = dirname(folder)) {
    const fields = await fieldsIn(folder, read);
    nearest ??= fields;
    const browser: BrowserMap | undefined =
      typeof fields?.browser === "object" ? fields.browser : undefined;
    if (browser !== undefined || dirname(folder) === folder) {
      return { imports: nearest?.imports ?? {}, browser };
    }
  }
}

const maxConditionDepth = 32;

/** The target of an `exports` or `imports` value under `conditions`, as Node picks it. */
export function targetOf(
  value: unknown,
  conditions: readonly string[],
  depth = 0,
): string | undefined {
  if (depth > maxConditionDepth) {
    throw new Error(
      `its package.json nests the conditions of a target deeper than ${String(maxConditionDepth)} levels`,
    );
  }
  if (typeof value === "string") return value;
  const options: readonly unknown[] = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null
      ? Object.entries(value)
          .filter(([condition]) => conditions.includes(condition))
          .map(([, nested]): unknown => nested)
      : [];
  for (const option of options) {
    const target = targetOf(option, conditions, depth + 1);
    if (target !== undefined) return target;
  }
  return undefined;
}

const patternKeyCompare = (a: string, b: string): number =>
  b.indexOf("*") - a.indexOf("*") || b.length - a.length;

function patternMatch(key: string, spec: string): string | undefined {
  const [head = "", tail = ""] = key.split("*");
  if (!spec.startsWith(head) || spec === head) return undefined;
  if (tail !== "" && (!spec.endsWith(tail) || spec.length < key.length)) return undefined;
  return spec.slice(head.length, spec.length - tail.length);
}

/** The first key with one `*` of an `exports` or `imports` map matching `spec` in PATTERN_KEY_COMPARE order. */
export function patternEntry(
  map: Readonly<Record<string, unknown>>,
  spec: string,
): { readonly key: string; readonly match: string } | undefined {
  const patterns = Object.keys(map).filter((key) => key.split("*").length === 2);
  for (const key of patterns.sort(patternKeyCompare)) {
    const match = patternMatch(key, spec);
    if (match !== undefined) return { key, match };
  }
  return undefined;
}

function importsTarget(
  imports: Readonly<Record<string, unknown>>,
  spec: string,
  conditions: readonly string[],
) {
  if (!spec.includes("*") && Object.hasOwn(imports, spec))
    return targetOf(imports[spec], conditions);
  const entry = patternEntry(imports, spec);
  return entry && targetOf(imports[entry.key], conditions)?.replaceAll("*", entry.match);
}

const decidedBy = (target: string | false | undefined): Decided | undefined =>
  target === undefined
    ? undefined
    : target === false || /^\.\.?\//.test(target)
      ? esbuildDecision
      : { kind: "bare", spec: target };

/** What the importing package's `browser` or `imports` map decides for `spec` imported from `from`. */
export async function decided(
  spec: string,
  from: string,
  require: boolean,
  read: FieldsRead,
): Promise<Decided | undefined> {
  const scopes = await scopesAbove(from, read);
  const conditions = ["browser", require ? "require" : "import", "module", "default"];
  if (spec.startsWith("#"))
    return decidedBy(importsTarget(scopes.imports, spec, conditions)) ?? esbuildDecision;
  const { browser } = scopes;
  return browser && Object.hasOwn(browser, spec) ? decidedBy(browser[spec]) : undefined;
}

// --- Relative import resolution ---

export const resolveExtensions: readonly string[] = [
  ".js",
  ".json",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".jsx",
];

const typeScriptOf: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

type ResolvedRelative =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "refused" };

const refusedRelative: ResolvedRelative = { kind: "refused" };
const FolderManifest = z.looseObject({ main: z.string().optional() });

const kindOf = (path: string): Promise<"file" | "folder" | undefined> =>
  stat(path).then(
    (stats) => (stats.isFile() ? "file" : stats.isDirectory() ? "folder" : undefined),
    () => undefined,
  );

async function fileAt(base: string): Promise<string | undefined> {
  const ext = extname(base).toLowerCase();
  const stem = base.slice(0, base.length - ext.length);
  const candidates = [
    base,
    ...(typeScriptOf[ext] ?? []).map((source) => `${stem}${source}`),
    ...resolveExtensions.map((extension) => `${base}${extension}`),
  ];
  for (const candidate of candidates) if ((await kindOf(candidate)) === "file") return candidate;
  return undefined;
}

async function mainOf(folder: string): Promise<string | undefined> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  if (read.kind !== "read") return undefined;
  return FolderManifest.safeParse(parsedJson(read.text)).data?.main;
}

async function folderFile(folder: string): Promise<string | undefined> {
  if ((await kindOf(folder)) !== "folder") return undefined;
  const main = await mainOf(folder);
  const fromMain =
    main === undefined
      ? undefined
      : ((await fileAt(resolve(folder, main))) ??
        (await fileAt(join(resolve(folder, main), "index"))));
  return fromMain ?? (await fileAt(join(folder, "index")));
}

/** Resolves relative import `spec` from `from` inside workspace `root`, enforcing the path rule. */
export async function resolveRelative(
  root: string,
  from: string,
  spec: string,
): Promise<ResolvedRelative> {
  const base = resolve(from, spec);
  if (!isWorkspacePath(root, base)) return refusedRelative;
  const file = (await fileAt(base)) ?? (await folderFile(base));
  if (file === undefined) return { kind: "missing", path: base };
  const real = await realpath(file).catch(() => undefined);
  const allowed =
    real !== undefined && isWorkspaceModule(root, file) && isWorkspaceModule(root, real);
  return allowed ? { kind: "file", path: file } : refusedRelative;
}

// --- Case-spelling checks (prevents duplicate module instances on case-insensitive filesystems) ---

async function entryIn(
  folder: string,
  segment: string,
  extensions = false,
): Promise<string | undefined> {
  const names = await readdir(folder).catch((): string[] => []);
  const same = (name: string) => name === segment || (extensions && name.startsWith(`${segment}.`));
  if (names.some(same)) return segment;
  const lower = segment.toLowerCase();
  return names.find(
    (name) =>
      name.toLowerCase() === lower || (extensions && name.toLowerCase().startsWith(`${lower}.`)),
  );
}

/** The name of the package folder `name` finds under `lookup`'s node_modules, as spelled on disk. */
export async function installedAs(lookup: string, name: string): Promise<string | undefined> {
  let parent = join(lookup, "node_modules");
  const spelled: string[] = [];
  for (const segment of name.split("/")) {
    const found = await entryIn(parent, segment);
    if (found === undefined) return undefined;
    spelled.push(found);
    parent = join(parent, found);
  }
  return spelled.join("/");
}

const ExportsUnknown = z.looseObject({ exports: z.unknown().optional() });
const SubpathMap = z.record(z.string(), z.unknown());
const pageImportConditions = ["browser", "import", "module", "default"];

async function pathAsWritten(
  folder: string,
  rel: string,
  extensions: boolean,
): Promise<string | undefined> {
  const segments = rel.split("/");
  let parent = folder;
  const spelled: string[] = [];
  for (const [at, segment] of segments.entries()) {
    const found = await entryIn(parent, segment, extensions && at === segments.length - 1);
    if (found === undefined) return undefined;
    spelled.push(found.startsWith(`${segment}.`) ? segment : found);
    parent = join(parent, found);
  }
  return spelled.join("/");
}

async function patternFile(folder: string, subpath: string, exportsField: unknown) {
  const map = SubpathMap.safeParse(exportsField).data;
  const spec = `./${subpath}`;
  if (map === undefined || Object.hasOwn(map, spec)) return undefined;
  const entry = patternEntry(map, spec);
  const target = entry && targetOf(map[entry.key], pageImportConditions);
  if (entry === undefined || target?.startsWith("./") !== true) return undefined;
  const file = target.slice(2).replaceAll("*", entry.match);
  const written = await pathAsWritten(folder, file, false);
  return written === undefined ? undefined : { entry, at: target.indexOf("*") - 2, file, written };
}

async function patternAsWritten(
  folder: string,
  subpath: string,
  exportsField: unknown,
): Promise<string | undefined> {
  const found = await patternFile(folder, subpath, exportsField);
  if (found === undefined || found.written === found.file) return undefined;
  const { entry, at, written } = found;
  const match = at < 0 ? entry.match : written.slice(at, at + entry.match.length);
  const corrected = entry.key.replace("*", match).slice(2);
  return corrected === subpath ? undefined : corrected;
}

/** The spelling on disk of `subpath` when it differs only by case; undefined when exact or missing. */
export async function subpathAsWritten(
  folder: string,
  subpath: string,
): Promise<string | undefined> {
  if (subpath === "") return undefined;
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const fields =
    read.kind === "read" ? ExportsUnknown.safeParse(parsedJson(read.text)).data : undefined;
  if (fields?.exports !== undefined) return patternAsWritten(folder, subpath, fields.exports);
  const written = await pathAsWritten(folder, subpath, true);
  return written === undefined || written === subpath ? undefined : written;
}

// --- Static package assets (WASM, CSS, fonts, media) ---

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

const otherAssetTypes: Readonly<Record<string, string>> = {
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

const maxAssetBytes = 1024 * 1024 * 1024;
const assetConditions = ["browser", "import", "module", "style", "default"];
const ExportsMap = z.looseObject({
  exports: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

export type Asset = {
  readonly handle: FileHandle;
  readonly type: string;
  readonly size: number;
  readonly etag: string;
};

/** Whether `subpath` names a static asset file served directly rather than bundled. */
export const isAssetPath = (subpath: string): boolean => {
  const extension = extname(subpath).toLowerCase();
  return Object.hasOwn(assetTypes, extension) || Object.hasOwn(otherAssetTypes, extension);
};

function assetTypeOf(folder: string, path: string): string | undefined {
  const extension = extname(path).toLowerCase();
  const asset = assetTypes[extension];
  return isLinkedPackage(folder) ? asset : (asset ?? otherAssetTypes[extension]);
}

async function exportedAssetFile(folder: string, subpath: string): Promise<string | undefined> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const map =
    read.kind === "read" ? ExportsMap.safeParse(parsedJson(read.text)).data?.exports : undefined;
  const key = `./${subpath}`;
  let target: string | undefined;
  try {
    target =
      map !== undefined && Object.hasOwn(map, key)
        ? targetOf(map[key], assetConditions)
        : undefined;
  } catch {
    return undefined;
  }
  if (typeof target !== "string" || !target.startsWith("./")) return undefined;
  return realpath(join(folder, target)).catch(() => undefined);
}

const openNoFollow = async (path: string): Promise<FileHandle | undefined> =>
  open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(
    () => undefined,
  );

/** Opens a static package asset under `folder`, refusing symlinks, escapes, and hidden segments. */
export async function packageAsset(folder: string, subpath: string): Promise<Asset | undefined> {
  const real =
    (await realpath(join(folder, ...subpath.split("/"))).catch(() => undefined)) ??
    (await exportedAssetFile(folder, subpath));
  if (!real?.startsWith(`${folder}${sep}`)) return undefined;
  const type = assetTypeOf(folder, real);
  const hidden = relative(folder, real)
    .split(sep)
    .some((segment) => segment.startsWith("."));
  if (type === undefined || hidden) return undefined;
  const handle = await openNoFollow(real);
  if (handle === undefined) return undefined;
  const stats = await handle.stat().catch(() => undefined);
  if (stats?.isFile() !== true || stats.size > maxAssetBytes) {
    await handle.close();
    return undefined;
  }
  const etag = `"${stats.ino.toString(36)}-${stats.size.toString(36)}-${Math.trunc(stats.mtimeMs).toString(36)}"`;
  return { handle, type, size: stats.size, etag };
}
