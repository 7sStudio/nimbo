// Split package bundling for /npm/: multi-entry code-splitting with esbuild chunks, bounded
// fallback search around failing entries, symlink-safe disk cache (`group.json` + chunks),
// in-memory failure/recent build caching, and standalone cache-backed package bundling.
import { createHash } from "node:crypto";
import { lstat, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { Metafile } from "esbuild";
import { z } from "zod";

import { writeAtomically } from "../atomicWrite.js";
import { readRegularFile } from "../regularFile.js";
import type { Built, Seen } from "./bundle.js";
import {
  bundlePackage,
  buildUnder,
  checkedInputs,
  entryOf,
  packagePlugin,
  probeReadDirs,
  refusal,
} from "./bundle.js";
import type {
  BareImport,
  BuildQueue,
  CachedSpec,
  OnPackageLoad,
  Resolver,
  Where,
} from "./cache.js";
import {
  BuildTimedOut,
  bundleName,
  cacheFolder,
  cleared,
  current,
  importsHold,
  importsText,
  importsUnchanged,
  keysRecorded,
  lookupBundle,
  madeCacheFolder,
  maxBundleBytes,
  metaText,
  readCacheFile,
  writeBundleCache,
} from "./cache.js";
import { commonJsMark, packageCommonJsNames, splitPrelude, withNamedExports } from "./commonJs.js";
import type { FoundPackage, Identity } from "./resolve.js";
import {
  identitiesHold,
  identityOf,
  inputsUnchanged,
  isLinkedPackage,
  parsedJson,
  recordText,
  resolveExtensions,
  targetOf,
} from "./resolve.js";

// --- Standalone cache-backed bundle helper ---

/** Returns a cached standalone bundle when fresh, else builds and caches it. */
export async function cachedBundle(
  where: Where,
  spec: CachedSpec,
  signal: AbortSignal,
): Promise<Built> {
  const { version } = spec.found;
  const name = bundleName(spec.subpath);
  await cleared(where, spec.dir);
  const found = await lookupBundle(where, spec, name);
  if (found.text !== undefined) return { ok: true, text: found.text };
  const subpath = spec.subpath === "" ? "" : `/${spec.subpath}`;
  where.log.info({ spec: `${spec.name}${subpath}`, version }, "bundling a package for the page");
  const built = await bundlePackage(
    {
      name: spec.name,
      subpath,
      base: spec.base,
      found: spec.found,
      siblings: spec.siblings ?? [""],
    },
    where.resolver,
    signal,
    where.onLoad,
  );
  if (!built.ok) return built;
  const inputs = found.own ? (built.inputs ?? []) : undefined;
  await writeBundleCache(where, {
    dir: spec.dir,
    name,
    body: built.text,
    inputs,
    imports: importsText(built.imports),
    meta: metaText(spec.name, version),
  });
  return { ok: true, text: built.text };
}

// --- Multi-entry split bundle builder ---

const maxEntries = 4000;
const ExportsRecordSchema = z.looseObject({
  exports: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
const splitConditions = ["browser", "import", "module", "default"];

const isModuleFile = async (folder: string, target: string | undefined): Promise<boolean> =>
  target !== undefined &&
  target.startsWith("./") &&
  /\.(?:[cm]?[jt]s|[jt]sx|vue)$/i.test(target) &&
  (await stat(join(folder, target)).then(
    (stats) => stats.isFile(),
    () => false,
  ));

async function groupSubpaths(folder: string): Promise<readonly string[]> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const map =
    read.kind === "read"
      ? ExportsRecordSchema.safeParse(parsedJson(read.text)).data?.exports
      : undefined;
  if (map === undefined || !Object.keys(map).some((key) => key.startsWith("."))) return [""];
  const keys = Object.keys(map).filter(
    (key) => key === "." || (key.startsWith("./") && !key.includes("*")),
  );
  if (keys.length > maxEntries) return [];
  const kept = await Promise.all(
    keys.map(async (key) =>
      (await isModuleFile(folder, targetOf(map[key], splitConditions))) ? [key.slice(1)] : [],
    ),
  );
  return kept.flat();
}

async function entryFiles(folder: string, subpaths: readonly string[]) {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  const map =
    read.kind === "read"
      ? ExportsRecordSchema.safeParse(parsedJson(read.text)).data?.exports
      : undefined;
  const files = new Map<string, string>();
  for (const subpath of subpaths) {
    const target = map === undefined ? undefined : targetOf(map[`.${subpath}`], splitConditions);
    if (target?.startsWith("./") === true) files.set(subpath, join(folder, target));
  }
  return files;
}

type Group =
  | {
      readonly ok: true;
      readonly entries: ReadonlyMap<string, string>;
      readonly chunks: ReadonlyMap<string, string>;
      readonly inputs: readonly Identity[] | undefined;
      readonly imports: readonly BareImport[];
      readonly left: readonly string[];
    }
  | { readonly ok: false };

type GroupPackage = {
  readonly name: string;
  readonly base: string;
  readonly found: FoundPackage;
  readonly subpaths: readonly string[];
};

const outName = ".nimbo-out";

const placeOf = (outdir: string, path: string) => {
  const below = relative(outdir, path).split(sep).join("/");
  const entry = /^\.entries\/(\d+)\.js$/.exec(below)?.[1];
  const chunk = /^\.chunks\/([A-Z0-9]{8})\.js$/.exec(below)?.[1];
  return { entry: entry === undefined ? undefined : Number(entry), chunk };
};

const withEntryUrls = (text: string, pkg: GroupPackage): string =>
  text.replaceAll(
    new RegExp(
      `"${pkg.base.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.entries/(\\d+)\\.js"`,
      "g",
    ),
    (whole, at: string) => {
      const subpath = pkg.subpaths[Number(at)];
      return subpath === undefined ? whole : JSON.stringify(`${pkg.base}${subpath}`);
    },
  );

async function commonJsEntries(lookup: string, metafile: Metafile) {
  const points = Object.values(metafile.outputs).flatMap(({ entryPoint }) =>
    entryPoint !== undefined && metafile.inputs[entryPoint]?.format === "cjs" ? [entryPoint] : [],
  );
  const files = await Promise.all(points.map((point) => realpath(resolve(lookup, point))));
  return new Map(points.map((point, at) => [point, files[at] ?? ""]));
}

function asGroupEntry(
  text: string,
  entryPoint: string | undefined,
  commonJs: {
    readonly files: ReadonlyMap<string, string>;
    readonly names: ReadonlyMap<string, string[]>;
  },
) {
  const file = entryPoint === undefined ? undefined : commonJs.files.get(entryPoint);
  if (file === undefined) return text;
  return `${commonJsMark}${withNamedExports(text, commonJs.names.get(file) ?? [])}`;
}

async function bundleGroup(
  pkg: GroupPackage,
  resolver: Resolver,
  signal: AbortSignal,
  onLoad?: OnPackageLoad,
): Promise<Group> {
  const { folder, lookup } = pkg.found;
  const seen: Seen = { requires: [], imports: [], identities: new Map() };
  const bundling = { name: pkg.name, base: pkg.base, subpath: "", lookup, folder, exports: [] };
  const specs = await Promise.all(
    pkg.subpaths.map((subpath) => entryOf(pkg.name, subpath, folder)),
  );
  const mode = {
    split: true,
    linked: isLinkedPackage(folder),
    signal,
    entries: specs,
    ...(onLoad === undefined ? {} : { onLoad }),
  };
  const outdir = join(lookup, outName);
  const made = await buildUnder(
    {
      entryPoints: specs.map((spec, at) => ({ in: spec, out: `.entries/${String(at)}` })),
      absWorkingDir: lookup,
      plugins: [packagePlugin(resolver, bundling, seen, mode)],
      resolveExtensions: [...resolveExtensions],
      splitting: true,
      outdir,
      chunkNames: ".chunks/[hash]",
      publicPath: `${pkg.base}/`,
    },
    signal,
  );
  const checked = await checkedInputs(folder, lookup, made.metafile, seen);
  if (!checked.ok) return refusal;
  const files = await commonJsEntries(lookup, made.metafile);
  const readDirs = probeReadDirs(resolver.root, folder);
  const commonJs = {
    files,
    names: await packageCommonJsNames([...files.values()], signal, readDirs),
  };
  signal.throwIfAborted();
  const entries = new Map<string, string>();
  const chunks = new Map<string, string>();
  for (const file of made.files) {
    const place = placeOf(outdir, file.path);
    const key = relative(lookup, file.path).split(sep).join("/");
    const entryPoint = made.metafile.outputs[key]?.entryPoint;
    const pointed = withEntryUrls(file.text, pkg);
    const shaped =
      place.entry === undefined ? pointed : asGroupEntry(pointed, entryPoint, commonJs);
    const text = `${splitPrelude(seen.requires, pkg, shaped)}${shaped}`;
    const subpath = place.entry === undefined ? undefined : pkg.subpaths[place.entry];
    if (subpath !== undefined) entries.set(subpath, text);
    if (place.chunk !== undefined) chunks.set(place.chunk, text);
  }
  return { ok: true, entries, chunks, inputs: checked.inputs, imports: seen.imports, left: [] };
}

// --- Bounded binary search around failing split entries ---

const maxLeft = 64;

type SearchBudget = { readonly deadline: number; trials: number };

class SplitGaveUp extends Error {
  constructor(reason: string) {
    super(`its entries could not be bundled together: ${reason}`);
    this.name = "SplitGaveUp";
  }
}

type SplitSearch = {
  readonly resolver: Resolver;
  readonly signal: AbortSignal;
  readonly budget: SearchBudget;
  readonly onLoad?: OnPackageLoad;
};

async function attemptSplit(pkg: GroupPackage, search: SplitSearch): Promise<Group | Error> {
  if (search.budget.trials <= 0 || Date.now() > search.budget.deadline) {
    throw new SplitGaveUp("the search for the entries that fail ran out of its budget");
  }
  search.budget.trials -= 1;
  try {
    const group = await bundleGroup(pkg, search.resolver, search.signal, search.onLoad);
    return group.ok ? group : new Error("a file it reads is not one a page may load");
  } catch (error) {
    search.signal.throwIfAborted();
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function namedFailingEntries(pkg: GroupPackage, failure: Error): Promise<string[]> {
  const errors: unknown = Reflect.get(failure, "errors");
  if (!Array.isArray(errors)) return [];
  const located = errors.map((error: unknown) => {
    const file: unknown = Reflect.get(Object(Reflect.get(Object(error), "location")), "file");
    const path = typeof file === "string" ? resolve(pkg.found.lookup, file) : "";
    return realpath(path).catch(() => "");
  });
  const files = new Set(await Promise.all(located));
  const targets = await entryFiles(pkg.found.folder, pkg.subpaths);
  const real = await Promise.all(
    [...targets].map(
      async ([subpath, file]) => [subpath, await realpath(file).catch(() => file)] as const,
    ),
  );
  return real.filter(([, file]) => files.has(file)).map(([subpath]) => subpath);
}

async function findFailingEntries(
  pkg: GroupPackage,
  search: SplitSearch,
  left: string[],
): Promise<void> {
  const [only] = pkg.subpaths;
  if (pkg.subpaths.length === 1 && only !== undefined) {
    left.push(only);
    if (left.length > maxLeft) throw new SplitGaveUp(`more than ${String(maxLeft)} of them fail`);
    return;
  }
  const half = Math.ceil(pkg.subpaths.length / 2);
  for (const part of [pkg.subpaths.slice(0, half), pkg.subpaths.slice(half)]) {
    const tried = await attemptSplit({ ...pkg, subpaths: part }, search);
    if (tried instanceof Error) await findFailingEntries({ ...pkg, subpaths: part }, search, left);
  }
}

const withoutEntries = (pkg: GroupPackage, left: readonly string[]): string[] =>
  pkg.subpaths.filter((subpath) => !left.includes(subpath));

async function bundleGroupAround(
  pkg: GroupPackage,
  resolver: Resolver,
  ctx: {
    readonly signal: AbortSignal;
    readonly budget: SearchBudget;
    readonly onLoad?: OnPackageLoad;
  },
): Promise<Group> {
  const search = { resolver, ...ctx };
  const first = await attemptSplit(pkg, search);
  if (!(first instanceof Error)) return first;
  const left = await namedFailingEntries(pkg, first);
  let rest: Group | Error = first;
  if (left.length > 0)
    rest = await attemptSplit({ ...pkg, subpaths: withoutEntries(pkg, left) }, search);
  if (rest instanceof Error) {
    await findFailingEntries({ ...pkg, subpaths: withoutEntries(pkg, left) }, search, left);
    if (withoutEntries(pkg, left).length === 0) throw new SplitGaveUp(first.message);
    rest = await attemptSplit({ ...pkg, subpaths: withoutEntries(pkg, left) }, search);
  }
  if (rest instanceof Error || withoutEntries(pkg, left).length === 0)
    throw new SplitGaveUp(first.message);
  return rest.ok ? { ...rest, left } : rest;
}

// --- Split group disk cache ---

const GroupManifestSchema = z.object({
  entries: z.record(z.string(), z.number()),
  chunks: z.record(z.string(), z.number()),
  previous: z.record(z.string(), z.number()).optional(),
});
type GroupManifest = z.infer<typeof GroupManifestSchema>;

const UnsplitSchema = z.object({ reason: z.string(), stamp: z.string() });
const maxManifestBytes = 16 * 1024 * 1024;
const writesAtOnce = 32;
const manifestsKept = 256;

type Held =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "absent" }
  | { readonly kind: "none" };

const heldAbsent: Held = { kind: "absent" };
const heldNone: Held = { kind: "none" };

const manifests = new Map<string, { readonly stamp: string; readonly manifest: GroupManifest }>();

const stampOfFile = (path: string): Promise<string | undefined> =>
  lstat(path).then(
    (stats) => `${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeMs)}`,
    () => undefined,
  );

function rememberManifest(
  key: string,
  value: { readonly stamp: string; readonly manifest: GroupManifest },
): void {
  manifests.delete(key);
  manifests.set(key, value);
  const [oldest] = manifests.keys();
  if (manifests.size > manifestsKept && oldest !== undefined) manifests.delete(oldest);
}

async function manifestIn(folder: string): Promise<GroupManifest | undefined> {
  const path = join(folder, "group.json");
  const stamp = await stampOfFile(path);
  const held = manifests.get(path);
  if (stamp !== undefined && held?.stamp === stamp) return held.manifest;
  const read = await readCacheFile(path, maxManifestBytes);
  const manifest =
    read === undefined ? undefined : GroupManifestSchema.safeParse(parsedJson(read)).data;
  if (stamp !== undefined && manifest !== undefined) rememberManifest(path, { stamp, manifest });
  return manifest;
}

const sized = (text: string | undefined, size: number | undefined): Held =>
  text !== undefined && Buffer.byteLength(text) === size ? { kind: "text", text } : heldAbsent;

async function stillGoodGroup(where: Where, spec: CachedSpec, folder: string): Promise<boolean> {
  if (!(await current(folder))) return false;
  if (
    isLinkedPackage(spec.found.folder) &&
    !(await inputsUnchanged(join(folder, "group.inputs.json")))
  ) {
    return false;
  }
  const imports = join(folder, "group.imports.json");
  if (!(await importsUnchanged(where.resolver, imports))) return false;
  const record = await readCacheFile(imports, maxManifestBytes);
  return record !== undefined && (await keysRecorded(where.resolver.index, record));
}

async function heldEntry(where: Where, spec: CachedSpec): Promise<Held> {
  await cleared(where, spec.dir);
  const folder = await cacheFolder(where.cacheDir, spec.dir);
  if (folder?.present !== true) return heldAbsent;
  const manifest = await manifestIn(folder.path);
  if (manifest === undefined || !(await stillGoodGroup(where, spec, folder.path)))
    return heldAbsent;
  const size = manifest.entries[spec.subpath === "" ? "" : `/${spec.subpath}`];
  if (size === undefined) return heldNone;
  return sized(
    await readCacheFile(join(folder.path, bundleName(spec.subpath)), maxBundleBytes),
    size,
  );
}

async function heldChunk(where: Where, spec: CachedSpec, hash: string): Promise<Held> {
  await cleared(where, spec.dir);
  const folder = await cacheFolder(where.cacheDir, `${spec.dir}/chunks`);
  if (folder?.present !== true) return heldAbsent;
  const entry = dirname(folder.path);
  if (!(await current(entry))) return heldAbsent;
  const manifest = await manifestIn(entry);
  if (manifest === undefined) return heldAbsent;
  const size = manifest.chunks[hash] ?? manifest.previous?.[hash];
  if (size === undefined) return heldNone;
  return sized(await readCacheFile(join(folder.path, `${hash}.js`), maxBundleBytes), size);
}

async function writeAllFiles(files: readonly (readonly [string, string])[]): Promise<void> {
  for (let at = 0; at < files.length; at += writesAtOnce) {
    const some = files.slice(at, at + writesAtOnce);
    await Promise.all(some.map(([path, text]) => writeAtomically(path, text, { durable: false })));
  }
}

const sizesOf = (texts: ReadonlyMap<string, string>): Record<string, number> =>
  Object.fromEntries([...texts].map(([key, text]) => [key, Buffer.byteLength(text)]));

async function linkedInputs(spec: CachedSpec, inputs: readonly Identity[] | undefined) {
  const manifest = await identityOf(join(spec.found.folder, "package.json"));
  return inputs === undefined || manifest === undefined ? [] : [...inputs, manifest];
}

async function pruneChunks(folder: string, kept: Readonly<Record<string, number>>): Promise<void> {
  const names = await readdir(folder);
  const stale = names.filter((name) => !Object.hasOwn(kept, name.replace(/\.js$/, "")));
  await Promise.all(stale.map((name) => rm(join(folder, name), { force: true })));
}

async function cacheGroup(
  where: Where,
  spec: CachedSpec,
  group: Extract<Group, { ok: true }>,
): Promise<boolean> {
  try {
    const folder = await madeCacheFolder(where.cacheDir, spec.dir);
    const chunks = await madeCacheFolder(where.cacheDir, `${spec.dir}/chunks`);
    if (folder === undefined || chunks === undefined) return false;
    await writeAllFiles([
      ...[...group.chunks].map(([hash, text]) => [join(chunks, `${hash}.js`), text] as const),
      ...[...group.entries].map(
        ([subpath, text]) => [join(folder, bundleName(subpath.slice(1))), text] as const,
      ),
    ]);
    if (isLinkedPackage(spec.found.folder)) {
      const inputs = await linkedInputs(spec, group.inputs);
      await writeAtomically(join(folder, "group.inputs.json"), recordText(inputs));
    }
    await writeAtomically(join(folder, "group.imports.json"), importsText(group.imports));
    const chunkSizes = sizesOf(group.chunks);
    const before = (await current(folder)) ? await manifestIn(folder) : undefined;
    const previous = Object.fromEntries(
      Object.entries(before?.chunks ?? {}).filter(([hash]) => !Object.hasOwn(chunkSizes, hash)),
    );
    const manifest = { entries: sizesOf(group.entries), chunks: chunkSizes, previous };
    await writeAtomically(join(folder, "group.json"), `${JSON.stringify(manifest)}\n`);
    await writeAtomically(join(folder, "meta.json"), metaText(spec.name, spec.found.version));
    await pruneChunks(chunks, { ...previous, ...chunkSizes });
    return true;
  } catch (error) {
    where.log.warn(
      { err: error, dir: spec.dir },
      "a split bundle could not be cached; it is built again next time",
    );
    return false;
  }
}

const packageStamp = (spec: CachedSpec): Promise<string> =>
  lstat(spec.found.folder).then(
    (stats) => String(stats.mtimeMs),
    () => "",
  );

async function heldUnsplit(where: Where, spec: CachedSpec): Promise<string | undefined> {
  if (isLinkedPackage(spec.found.folder)) return undefined;
  const folder = await cacheFolder(where.cacheDir, spec.dir);
  if (folder?.present !== true || !(await current(folder.path))) return undefined;
  const read = await readCacheFile(join(folder.path, "unsplit.json"), maxManifestBytes);
  const mark = read === undefined ? undefined : UnsplitSchema.safeParse(parsedJson(read)).data;
  return mark?.stamp === (await packageStamp(spec)) ? mark.reason : undefined;
}

async function cacheUnsplit(where: Where, spec: CachedSpec, reason: string): Promise<void> {
  if (isLinkedPackage(spec.found.folder)) return;
  try {
    const folder = await madeCacheFolder(where.cacheDir, spec.dir);
    if (folder === undefined) return;
    const mark = { reason, stamp: await packageStamp(spec) };
    await writeAtomically(join(folder, "unsplit.json"), `${JSON.stringify(mark)}\n`);
    if (!(await current(folder))) {
      await writeAtomically(join(folder, "meta.json"), metaText(spec.name, spec.found.version));
    }
  } catch (error) {
    where.log.warn({ err: error, dir: spec.dir }, "a package's unsplit mark could not be cached");
  }
}

// --- In-memory failure & recent split-build memory ---

const maxStampFiles = 20_000;
const stampMs = 2000;
export const timedOutMs = 60_000;

async function walkStamp(folder: string): Promise<string> {
  const hash = createHash("sha256");
  const folders = [folder];
  let files = 0;
  for (
    let next = folders.pop();
    next !== undefined && files < maxStampFiles;
    next = folders.pop()
  ) {
    const entries = await readdir(next, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(next, entry.name);
      if (entry.isDirectory()) folders.push(path);
      const stats = entry.isFile() ? await stat(path).catch(() => undefined) : undefined;
      if (stats !== undefined)
        hash.update(`${path}\0${String(stats.size)}\0${String(stats.mtimeMs)}\n`);
      files += 1;
    }
  }
  return hash.digest("hex");
}

const folderStamps = new Map<string, { readonly at: number; readonly stamp: Promise<string> }>();

function folderStamp(folder: string): Promise<string> {
  const held = folderStamps.get(folder);
  if (held !== undefined && Date.now() - held.at < stampMs) return held.stamp;
  const stamp = walkStamp(folder);
  folderStamps.set(folder, { at: Date.now(), stamp });
  if (folderStamps.size > 256) folderStamps.delete(folderStamps.keys().next().value ?? "");
  return stamp;
}

async function failureStampOf(spec: CachedSpec, root: string | undefined): Promise<string> {
  const { folder } = spec.found;
  const own = isLinkedPackage(folder)
    ? await folderStamp(folder)
    : String((await lstat(folder).catch(() => undefined))?.mtimeMs);
  if (root === undefined) return own;
  const modules = await lstat(join(root, "node_modules")).catch(() => undefined);
  return `${own}:${String(modules?.mtimeMs)}`;
}

/** Remembers failed package builds until their package or workspace `node_modules` stamp changes. */
export function createFailures(root?: string) {
  const failures = new Map<
    string,
    { readonly stamp: string; readonly error: Error; readonly until: number }
  >();
  return {
    get: async (key: string, spec: CachedSpec): Promise<Error | undefined> => {
      const held = failures.get(key);
      if (held === undefined) return undefined;
      if (Date.now() < held.until && held.stamp === (await failureStampOf(spec, root)))
        return held.error;
      failures.delete(key);
      return undefined;
    },
    add: async (key: string, spec: CachedSpec, error: Error, forMs = Infinity): Promise<void> => {
      failures.set(key, {
        stamp: await failureStampOf(spec, root),
        error,
        until: Date.now() + forMs,
      });
    },
    clear: (): void => {
      failures.clear();
    },
  };
}

function createRecent<T>(maxBytes: number, bytesOf: (value: T) => number) {
  const kept = new Map<string, { readonly value: T; readonly bytes: number }>();
  let total = 0;
  const drop = (key: string): void => {
    total -= kept.get(key)?.bytes ?? 0;
    kept.delete(key);
  };
  return {
    get: (key: string): T | undefined => kept.get(key)?.value,
    set: (key: string, value: T): void => {
      drop(key);
      const bytes = bytesOf(value);
      if (bytes > maxBytes) return;
      kept.set(key, { value, bytes });
      total += bytes;
      for (const oldest of kept.keys()) {
        if (total <= maxBytes) break;
        drop(oldest);
      }
    },
    clear: (): void => {
      kept.clear();
      total = 0;
    },
  };
}

// --- Coordinator for split package builds ---

type GroupRun =
  | (Extract<Group, { ok: true }> & { readonly cached: boolean })
  | { readonly ok: false }
  | { readonly failed: string; readonly timedOut: boolean };

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function subpathsMemo() {
  const known = new Map<
    string,
    { readonly stamp: string; readonly subpaths: Promise<readonly string[]> }
  >();
  return async (folder: string): Promise<readonly string[]> => {
    const identity = await identityOf(join(folder, "package.json"));
    const stamp = `${String(identity?.size)}:${String(identity?.mtimeMs)}`;
    const held = known.get(folder);
    if (held?.stamp === stamp) return held.subpaths;
    const subpaths = groupSubpaths(folder);
    known.set(folder, { stamp, subpaths });
    return subpaths;
  };
}

const maxTrials = 40;
const absentSymbol = Symbol("absent");
const recentBytes = 64 * 1024 * 1024;

type MadeGroup = Extract<Group, { ok: true }> & { readonly cached: boolean };

const textOfHeld = (held: Held): string | undefined | typeof absentSymbol =>
  held.kind === "absent" ? absentSymbol : held.kind === "text" ? held.text : undefined;

const bytesOfGroup = (made: MadeGroup): number =>
  [...made.entries.values(), ...made.chunks.values()].reduce(
    (sum, text) => sum + text.length * 2,
    0,
  );

async function groupStillHolds(where: Where, spec: CachedSpec, made: MadeGroup): Promise<boolean> {
  if (isLinkedPackage(spec.found.folder) && !(await identitiesHold(made.inputs ?? [])))
    return false;
  return importsHold(where.resolver, made.imports);
}

async function buildGroup(
  where: Where,
  spec: CachedSpec,
  subpaths: readonly string[],
  ctx: { readonly signal: AbortSignal; readonly searchMs: number },
): Promise<GroupRun> {
  const { signal } = ctx;
  const pkg = { name: spec.name, base: spec.base, found: spec.found, subpaths };
  const fields = { spec: spec.name, version: spec.found.version, entries: subpaths.length };
  where.log.info(fields, "bundling a package's entries together for the page");
  const budget = { deadline: Date.now() + ctx.searchMs, trials: maxTrials };
  try {
    const group = await bundleGroupAround(pkg, where.resolver, {
      signal,
      budget,
      ...(where.onLoad === undefined ? {} : { onLoad: where.onLoad }),
    });
    if (!group.ok) {
      return { failed: "a file it reads is not one a page may load", timedOut: false };
    }
    if (group.left.length > 0) {
      where.log.warn(
        { ...fields, left: group.left },
        "a package's entries that fail are built alone",
      );
    }
    const cached = await cacheGroup(where, spec, group);
    return { ...group, cached };
  } catch (error) {
    if (signal.aborted && !(signal.reason instanceof BuildTimedOut)) throw error;
    return {
      failed: errorMessageOf(signal.aborted ? signal.reason : error),
      timedOut: signal.aborted,
    };
  }
}

export function createGroups(where: Where, queue: BuildQueue<GroupRun>, searchMs: number) {
  const failures = createFailures();
  const recent = createRecent(recentBytes, bytesOfGroup);
  let subpathsOf = subpathsMemo();

  const failed = async (spec: CachedSpec): Promise<boolean> => {
    if ((await failures.get(spec.dir, spec)) !== undefined) return true;
    const marked = await heldUnsplit(where, spec);
    if (marked !== undefined) await failures.add(spec.dir, spec, new Error(marked));
    return marked !== undefined;
  };
  const subpaths = async (spec: CachedSpec): Promise<readonly string[]> =>
    (await failed(spec)) ? [] : subpathsOf(spec.found.folder);
  const kept = async (spec: CachedSpec): Promise<MadeGroup | undefined> => {
    const made = recent.get(spec.dir);
    return made !== undefined && !made.cached && (await groupStillHolds(where, spec, made))
      ? made
      : undefined;
  };
  const built = async (spec: CachedSpec, entries: readonly string[], signal: AbortSignal) => {
    const build = (inner: AbortSignal) =>
      buildGroup(where, spec, entries, { signal: inner, searchMs });
    const made = await queue(`group:${spec.dir}`, build, signal);
    if ("failed" in made) {
      if ((await failures.get(spec.dir, spec)) === undefined) {
        where.log.warn(
          { dir: spec.dir, reason: made.failed },
          "a package's entries are built one by one",
        );
        const error = new Error(made.failed);
        await failures.add(spec.dir, spec, error, made.timedOut ? timedOutMs : Infinity);
        if (!made.timedOut) await cacheUnsplit(where, spec, made.failed);
      }
      return undefined;
    }
    if (!made.ok) return undefined;
    recent.set(spec.dir, made);
    return made;
  };
  return {
    entry: async (spec: CachedSpec, signal: AbortSignal): Promise<string | undefined> => {
      const entries = await subpaths(spec);
      const subpath = spec.subpath === "" ? "" : `/${spec.subpath}`;
      if (!entries.includes(subpath)) return undefined;
      const held = textOfHeld(await heldEntry(where, spec));
      if (held !== absentSymbol) return held;
      const made = (await kept(spec)) ?? (await built(spec, entries, signal));
      return made?.entries.get(subpath);
    },
    chunk: async (spec: CachedSpec, hash: string, signal: AbortSignal) => {
      const held = textOfHeld(await heldChunk(where, spec, hash));
      if (held !== absentSymbol) return held;
      const text = recent.get(spec.dir)?.chunks.get(hash);
      if (text !== undefined) return text;
      const entries = await subpaths(spec);
      if (entries.length === 0) return undefined;
      return (await built(spec, entries, signal))?.chunks.get(hash);
    },
    siblings: async (spec: CachedSpec): Promise<readonly string[]> =>
      (await failed(spec)) ? subpathsOf(spec.found.folder) : subpaths(spec),
    reset: (): void => {
      failures.clear();
      recent.clear();
      subpathsOf = subpathsMemo();
    },
  };
}
