// Symlink-safe npm bundle cache, resolved-package key index & trust validation, bare import URL
// resolution, bare-import freshness records, bounded build queue, and atomic cache clearing.
import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, join } from "node:path";

import { version as esbuildVersion } from "esbuild";
import { z } from "zod";

import { isSymbolicLink, writeAtomically } from "../atomicWrite.js";
import { readRegularFile } from "../regularFile.js";
import type { FoundPackage, Identity, Lookups } from "./resolve.js";
import {
  createLookups,
  findPackage,
  inputsUnchanged,
  isLinkedPackage,
  isNormalAbsolute,
  isPlainSegment,
  isWorkspacePath,
  packageSpecOf,
  parsedJson,
  recordText,
} from "./resolve.js";

// --- Symlink-safe cache filesystem helpers ---

export async function readCacheFile(path: string, maxBytes: number): Promise<string | undefined> {
  const read = await readRegularFile(path, maxBytes, { follow: false });
  return read.kind === "read" ? read.text : undefined;
}

async function isRealFolder(path: string): Promise<boolean> {
  return lstat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
}

async function realFolderAt(path: string): Promise<boolean> {
  const stats = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  });
  if (stats === undefined) return false;
  if (stats.isDirectory()) return true;
  await unlink(path);
  return false;
}

export type CacheFolder = { readonly path: string; readonly present: boolean };

/** Validates an entry folder down from `cacheDir` via lstat, unlinking symlinks or stray files. */
export async function cacheFolder(cacheDir: string, dir: string): Promise<CacheFolder | undefined> {
  const segments = dir.split("/");
  if (!segments.every(isPlainSegment) || !(await isRealFolder(cacheDir))) return undefined;
  const path = join(cacheDir, ...segments);
  try {
    for (let depth = 1; depth <= segments.length; depth += 1) {
      if (!(await realFolderAt(join(cacheDir, ...segments.slice(0, depth))))) {
        return { path, present: false };
      }
    }
    return { path, present: true };
  } catch {
    return undefined;
  }
}

export async function madeCacheFolder(cacheDir: string, dir: string): Promise<string | undefined> {
  const folder = await cacheFolder(cacheDir, dir);
  if (folder === undefined) return undefined;
  if (!folder.present) await mkdir(folder.path, { recursive: true });
  return folder.path;
}

// --- Resolved-package key index & trust validation ---

const EntrySchema = z.object({
  folder: z.string(),
  from: z.string(),
  name: z.string(),
  version: z.string(),
});
type IndexEntry = z.infer<typeof EntrySchema>;

const PackageNameSchema = z.looseObject({ name: z.string().optional() });
const IndexFileSchema = z.object({ entries: z.record(z.string(), z.unknown()) });
const maxIndexBytes = 16 * 1024 * 1024;

const keyOf = (found: { readonly folder: string; readonly version: string }): string =>
  createHash("sha256").update(`${found.folder}\n${found.version}`).digest("hex").slice(0, 16);

async function nameAt(folder: string): Promise<string | undefined> {
  const read = await readRegularFile(join(folder, "package.json"), 1024 * 1024);
  return read.kind === "read"
    ? PackageNameSchema.safeParse(parsedJson(read.text)).data?.name
    : undefined;
}

type IndexView = { readonly root: string; readonly entries: ReadonlyMap<string, IndexEntry> };

async function anotherHolds(index: IndexView, folder: string, seen: Set<string>): Promise<boolean> {
  for (const [key, entry] of index.entries) {
    if (entry.folder !== folder || seen.has(key)) continue;
    if ((await foundIfHolds(index, key, seen)) !== undefined) return true;
  }
  return false;
}

async function trustedFrom(index: IndexView, from: string, seen: Set<string>): Promise<boolean> {
  if (isWorkspacePath(index.root, from)) return true;
  for (let folder = from; ; folder = dirname(folder)) {
    const name = await nameAt(folder);
    if (name !== undefined && (await findPackage(name, index.root))?.folder === folder) return true;
    if (await anotherHolds(index, folder, seen)) return true;
    if (dirname(folder) === folder) return false;
  }
}

async function isRealLookupFolder(from: string): Promise<boolean> {
  if (!isNormalAbsolute(from)) return false;
  try {
    return (await realpath(from)) === from && (await stat(from)).isDirectory();
  } catch {
    return false;
  }
}

async function foundIfHolds(
  index: IndexView,
  key: string,
  seen = new Set<string>(),
): Promise<FoundPackage | undefined> {
  const entry = index.entries.get(key);
  if (entry === undefined || keyOf(entry) !== key) return undefined;
  seen.add(key);
  if (!(await isRealLookupFolder(entry.from))) return undefined;
  const found = await findPackage(entry.name, entry.from);
  if (found?.folder !== entry.folder || found.version !== entry.version) return undefined;
  return (await trustedFrom(index, entry.from, seen)) ? found : undefined;
}

type WarnLog = {
  readonly warn: (fields: Readonly<Record<string, unknown>>, message: string) => void;
};

export type PackageIndex = {
  readonly record: (name: string, found: FoundPackage, from: string) => Promise<string>;
  readonly entryOf: (
    key: string,
  ) => Promise<(FoundPackage & { readonly name: string }) | undefined>;
};

async function loadIndex(
  cacheDir: string,
  path: string,
): Promise<{ map: Map<string, IndexEntry>; dropped: boolean }> {
  if (!(await isRealFolder(cacheDir))) return { map: new Map(), dropped: false };
  if (await isSymbolicLink(path).catch(() => false)) return { map: new Map(), dropped: true };
  const read = await readRegularFile(path, maxIndexBytes, { follow: false });
  if (read.kind !== "read") return { map: new Map(), dropped: false };
  const parsed = IndexFileSchema.safeParse(parsedJson(read.text));
  if (!parsed.success) return { map: new Map(), dropped: true };
  const map = new Map<string, IndexEntry>();
  for (const [key, value] of Object.entries(parsed.data.entries)) {
    const entry = EntrySchema.safeParse(value);
    if (/^[0-9a-f]{16}$/.test(key) && entry.success) map.set(key, entry.data);
  }
  return { map, dropped: map.size !== Object.keys(parsed.data.entries).length };
}

function indexWriterOf(cacheDir: string, path: string, log: WarnLog) {
  let writes: Promise<unknown> = Promise.resolve();
  return async (map: Map<string, IndexEntry>): Promise<void> => {
    const text = `${JSON.stringify({ entries: Object.fromEntries(map) })}\n`;
    const write = async (): Promise<void> => {
      await mkdir(cacheDir, { recursive: true });
      if (!(await isRealFolder(cacheDir))) throw new Error(`${cacheDir} is not a real folder`);
      await writeAtomically(path, text);
    };
    writes = writes.then(write).catch((error: unknown) => {
      log.warn(
        { err: error, path },
        "the index of /npm/ packages could not be written; this daemon keeps it",
      );
    });
    await writes;
  };
}

/** Recorded-keys-only index of `/npm/_/<key>/<name>` package folders for `root`. */
export function createPackageIndex(cacheDir: string, root: string, log: WarnLog): PackageIndex {
  const path = join(cacheDir, "_index.json");
  const persist = indexWriterOf(cacheDir, path, log);
  let entries: Promise<Map<string, IndexEntry>> | undefined;
  const loaded = (): Promise<Map<string, IndexEntry>> =>
    (entries ??= loadIndex(cacheDir, path).then(async ({ map, dropped }) => {
      if (dropped) await persist(map);
      return map;
    }));
  return {
    record: async (name, found, resolvedFrom) => {
      const from = await realpath(resolvedFrom).catch(() => resolvedFrom);
      const map = await loaded();
      const key = keyOf(found);
      if (map.get(key)?.from === from) return key;
      map.set(key, { folder: found.folder, from, name, version: found.version });
      await persist(map);
      return key;
    },
    entryOf: async (key) => {
      const map = await loaded();
      const entry = map.get(key);
      if (entry === undefined) return undefined;
      const found = await foundIfHolds({ root, entries: map }, key);
      if (found !== undefined) return { ...found, name: entry.name };
      map.delete(key);
      await persist(map);
      return undefined;
    },
  };
}

// --- Bare import URL resolution & recorded-imports freshness ---

export type Resolver = {
  readonly root: string;
  readonly index: PackageIndex;
  readonly entries: Map<string, Promise<ReadonlyMap<string, string>>>;
};

export type BareImport = {
  readonly spec: string;
  readonly from: string;
  readonly url: string | null;
};

/** Resolves bare import `spec` from `from` to `/npm/<name>` or `/npm/_/<key>/<name>`. */
export async function bareUrlOf(
  resolver: Resolver,
  spec: string,
  from: string,
  check?: Lookups,
): Promise<string | undefined> {
  const named = packageSpecOf(spec);
  const found = named && (await findPackage(named.name, from, check));
  if (named === undefined || found === undefined) return undefined;
  const tail = named.subpath === "" ? "" : `/${named.subpath}`;
  const pages = await findPackage(named.name, resolver.root, check);
  if (pages?.folder === found.folder) return `/npm/${named.name}${tail}`;
  const key =
    check === undefined ? await resolver.index.record(named.name, found, from) : keyOf(found);
  return `/npm/_/${key}/${named.name}${tail}`;
}

const ImportsRecordSchema = z.object({
  imports: z.array(z.object({ spec: z.string(), from: z.string(), url: z.string().nullable() })),
});
const maxRecordBytes = 16 * 1024 * 1024;

function once<T>(lines: readonly T[], keyOfLine: (line: T) => string): T[] {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = keyOfLine(line);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const importsText = (imports: readonly BareImport[]): string =>
  `${JSON.stringify({ imports: once(imports, ({ spec, from }) => JSON.stringify([spec, from])) })}\n`;

export async function importsHold(
  resolver: Resolver,
  imports: readonly BareImport[],
): Promise<boolean> {
  const lookups = createLookups();
  const lines = once(imports, (line) => JSON.stringify(line));
  const same = await Promise.all(
    lines.map(
      async ({ spec, from, url }) =>
        ((await bareUrlOf(resolver, spec, from, lookups)) ?? null) === url,
    ),
  );
  return same.every(Boolean);
}

export async function importsUnchanged(resolver: Resolver, path: string): Promise<boolean> {
  const read = await readRegularFile(path, maxRecordBytes, { follow: false });
  const record =
    read.kind === "read" ? ImportsRecordSchema.safeParse(parsedJson(read.text)).data : undefined;
  return record !== undefined && importsHold(resolver, record.imports);
}

// --- Standalone bundle cache primitives ---

export type NoteLog = {
  readonly info: (fields: Readonly<Record<string, unknown>>, message: string) => void;
  readonly warn: (fields: Readonly<Record<string, unknown>>, message: string) => void;
};

const pathRule = 11;
const CacheMetaSchema = z.looseObject({ esbuild: z.string(), rule: z.number().optional() });
const maxMetaBytes = 64 * 1024;
export const maxBundleBytes = 256 * 1024 * 1024;

export type CachedSpec = {
  readonly name: string;
  readonly subpath: string;
  readonly found: FoundPackage;
  readonly base: string;
  readonly dir: string;
  readonly siblings?: readonly string[];
};

type PackageLoadStep = {
  readonly name: string;
  readonly split: boolean;
  readonly path: string;
  readonly signal: AbortSignal;
};

export type OnPackageLoad = (step: PackageLoadStep) => Promise<void> | void;

export type Where = {
  readonly cacheDir: string;
  readonly log: NoteLog;
  readonly resolver: Resolver;
  readonly cleared: Map<string, Promise<void>>;
  readonly onLoad?: OnPackageLoad;
};

const currents = new Map<string, string>();

/** Whether `meta.json` in `path` matches the current esbuild version and path rule. */
export async function current(path: string): Promise<boolean> {
  const file = join(path, "meta.json");
  const identity = await lstat(file).then(
    (stats) => `${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeMs)}`,
    () => undefined,
  );
  if (identity === undefined) return false;
  if (currents.get(file) === identity) return true;
  const meta = await readCacheFile(file, maxMetaBytes);
  const stamp = meta === undefined ? undefined : CacheMetaSchema.safeParse(parsedJson(meta)).data;
  const good = stamp?.esbuild === esbuildVersion && stamp.rule === pathRule;
  if (good) currents.set(file, identity);
  if (currents.size > 1024) currents.delete(currents.keys().next().value ?? "");
  return good;
}

async function clearIfStale(where: Where, dir: string): Promise<void> {
  const folder = await cacheFolder(where.cacheDir, dir);
  if (folder?.present !== true || (await current(folder.path))) return;
  await rm(folder.path, { recursive: true, force: true }).catch((error: unknown) => {
    where.log.warn(
      { err: error, dir },
      "a stale cache folder could not be removed; its bundles are built again",
    );
  });
}

export function cleared(where: Where, dir: string): Promise<void> {
  const known = where.cleared.get(dir);
  if (known !== undefined) return known;
  const clearing = clearIfStale(where, dir);
  where.cleared.set(dir, clearing);
  return clearing;
}

export async function keysRecorded(index: PackageIndex, text: string): Promise<boolean> {
  const keys = new Set(
    [...text.matchAll(/\/npm\/_\/([0-9a-f]{16})\//g)].map((match) => match[1] ?? ""),
  );
  const entries = await Promise.all([...keys].map((key) => index.entryOf(key)));
  return entries.every((entry) => entry !== undefined);
}

export const metaText = (name: string, version: string): string =>
  `${JSON.stringify({ name, version, esbuild: esbuildVersion, rule: pathRule })}\n`;

const maxNameBytes = 200;
const caseless = (name: string): string =>
  name.replaceAll(/[A-Z]/g, (capital) => `^${capital.toLowerCase()}`);

export function bundleName(subpath: string): string {
  if (subpath === "") return "index.js";
  const name = `@${caseless(encodeURIComponent(subpath))}.js`;
  if (Buffer.byteLength(name) <= maxNameBytes) return name;
  return `@#${createHash("sha256").update(subpath).digest("hex")}.js`;
}

const recordOf = (file: string): string => `${file}.inputs.json`;
const importsOf = (file: string): string => `${file}.imports.json`;

export async function lookupBundle(where: Where, spec: CachedSpec, name: string) {
  const own = isLinkedPackage(spec.found.folder);
  const folder = await cacheFolder(where.cacheDir, spec.dir);
  if (folder?.present !== true) return { own, text: undefined };
  const file = join(folder.path, name);
  const fresh =
    (await current(folder.path)) &&
    (!own || (await inputsUnchanged(recordOf(file)))) &&
    (await importsUnchanged(where.resolver, importsOf(file)));
  const text = fresh ? await readCacheFile(file, maxBundleBytes) : undefined;
  const recorded = text !== undefined && (await keysRecorded(where.resolver.index, text));
  return { own, text: recorded ? text : undefined };
}

export async function heldBundle(where: Where, spec: CachedSpec): Promise<string | undefined> {
  await cleared(where, spec.dir);
  return (await lookupBundle(where, spec, bundleName(spec.subpath))).text;
}

export async function writeBundleCache(
  where: Where,
  entry: {
    readonly dir: string;
    readonly name: string;
    readonly body: string;
    readonly inputs: readonly Identity[] | undefined;
    readonly imports: string;
    readonly meta: string;
  },
): Promise<void> {
  try {
    const folder = await madeCacheFolder(where.cacheDir, entry.dir);
    if (folder === undefined) return;
    const file = join(folder, entry.name);
    await writeAtomically(file, entry.body);
    if (entry.inputs !== undefined) {
      await writeAtomically(recordOf(file), recordText(entry.inputs));
    }
    await writeAtomically(importsOf(file), entry.imports);
    await writeAtomically(join(folder, "meta.json"), entry.meta);
  } catch (error) {
    where.log.warn(
      { err: error, dir: entry.dir },
      "a bundle could not be cached; it is built again next time",
    );
  }
}

// --- Bounded build turn queue with deduplication & cancellation ---

export class BuildTimedOut extends Error {
  constructor(timeoutMs: number) {
    super(`its build ran past the limit of ${String(timeoutMs / 1000)} s and was stopped`);
    this.name = "BuildTimedOut";
  }
}

type Job<T> = {
  readonly result: Promise<T>;
  readonly cancel: AbortController;
  waiting: number;
};

export type Turns = {
  readonly take: <T>(work: (signal: AbortSignal) => Promise<T>, cancel: AbortSignal) => Promise<T>;
  readonly load: () => { readonly running: number; readonly queued: number };
};

export type BuildQueue<T> = (
  key: string,
  work: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
) => Promise<T>;

export const defaultConcurrency = (): number =>
  Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2)));

export const reasonOf = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason));

const abortedBy = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject: (reason: Error) => void) => {
    if (signal.aborted) reject(reasonOf(signal));
    signal.addEventListener(
      "abort",
      () => {
        reject(reasonOf(signal));
      },
      { once: true },
    );
  });

async function waitFor<T>(job: Job<T>, signal: AbortSignal): Promise<T> {
  job.waiting += 1;
  let left = false;
  const leave = (): void => {
    if (left) return;
    left = true;
    job.waiting -= 1;
    if (job.waiting === 0) job.cancel.abort(new Error("every request for the build went away"));
  };
  signal.addEventListener("abort", leave, { once: true });
  const gone = abortedBy(signal);
  gone.catch(() => undefined);
  try {
    return await Promise.race([job.result, gone]);
  } finally {
    signal.removeEventListener("abort", leave);
    if (signal.aborted) leave();
  }
}

export function createTurns(options: {
  readonly concurrency: number;
  readonly timeoutMs: number;
}): Turns {
  const waiting: (() => void)[] = [];
  let running = 0;
  const next = (): void => {
    while (running < options.concurrency && waiting.length > 0) waiting.shift()?.();
  };
  const turn = (cancel: AbortSignal): Promise<void> =>
    new Promise((resolve, reject: (reason: Error) => void) => {
      const start = (): void => {
        cancel.removeEventListener("abort", drop);
        running += 1;
        resolve();
      };
      const drop = (): void => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(reasonOf(cancel));
      };
      cancel.addEventListener("abort", drop, { once: true });
      waiting.push(start);
      next();
    });
  const take = async <T>(work: (signal: AbortSignal) => Promise<T>, cancel: AbortSignal) => {
    await turn(cancel);
    const limit = new AbortController();
    const timer = setTimeout(() => {
      limit.abort(new BuildTimedOut(options.timeoutMs));
    }, options.timeoutMs);
    try {
      return await work(AbortSignal.any([cancel, limit.signal]));
    } finally {
      clearTimeout(timer);
      running -= 1;
      next();
    }
  };
  return { take, load: () => ({ running, queued: waiting.length }) };
}

export function createBuildQueue<T>(turns: Turns): BuildQueue<T> {
  const jobs = new Map<string, Job<T>>();
  return (key, work, signal) => {
    signal.throwIfAborted();
    const existing = jobs.get(key);
    if (existing !== undefined && !existing.cancel.signal.aborted) return waitFor(existing, signal);
    const cancel = new AbortController();
    const job: Job<T> = { result: turns.take(work, cancel.signal), cancel, waiting: 0 };
    jobs.set(key, job);
    const done = (): void => {
      if (jobs.get(key) === job) jobs.delete(key);
    };
    job.result.then(done, done);
    return waitFor(job, signal);
  };
}

// --- Atomic npm cache clear ---

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

const asidePrefix = (cacheDir: string): string => `${basename(cacheDir)}.cleared-`;

async function bytesUnder(dir: string): Promise<number> {
  const entries: Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let bytes = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) bytes += await bytesUnder(path);
    else bytes += (await lstat(path).catch(() => undefined))?.size ?? 0;
  }
  return bytes;
}

const foldersIn = async (dir: string): Promise<readonly string[]> =>
  (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

async function entriesIn(dir: string): Promise<number> {
  let count = 0;
  for (const name of await foldersIn(dir)) {
    if (name === "_" || name.startsWith("@")) count += (await foldersIn(join(dir, name))).length;
    else count += 1;
  }
  return count;
}

/** Empties `cacheDir` atomically by renaming aside, recreating empty, measuring, and removing. */
export async function clearNpmCache(
  cacheDir: string,
): Promise<{ readonly entries: number; readonly bytes: number }> {
  const parent = dirname(cacheDir);
  const aside = join(
    parent,
    `${asidePrefix(cacheDir)}${String(process.pid)}-${randomBytes(4).toString("hex")}`,
  );
  let moved = true;
  try {
    await rename(cacheDir, aside);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
    moved = false;
  }
  await mkdir(cacheDir, { recursive: true });
  const stale = (await readdir(parent).catch(() => [])).filter(
    (name) => name.startsWith(asidePrefix(cacheDir)) && join(parent, name) !== aside,
  );
  const real = moved && (await lstat(aside)).isDirectory();
  const measured = real
    ? { entries: await entriesIn(aside), bytes: await bytesUnder(aside) }
    : { entries: 0, bytes: 0 };
  await Promise.all(
    [...(moved ? [aside] : []), ...stale.map((name) => join(parent, name))].map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
  return measured;
}
