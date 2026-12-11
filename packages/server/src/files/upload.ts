// Safe workspace file upload (`workspace.uploadFile`): validates name, extension, target folder,
// symlink boundaries, and decoded size (<= 25 MiB), then writes exclusively without overwriting (`-2`, `-3`, ...).
import { lstat, mkdir, open, realpath, rm } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

import { InvalidParams } from "@jsnb/core";

/** Largest decoded upload allowed (25 MiB). */
export const maxUploadBytes = 25 * 1024 * 1024;

/** Maximum base64 text length before decoding (with headroom for padding). */
const maxBase64Chars = Math.ceil(maxUploadBytes / 3) * 4 + 4;

/** Extensions accepted by workspace.uploadFile. */
const allowedExtensions = new Set([".csv", ".tsv", ".json", ".ndjson", ".sqlite", ".db"]);

/** Maximum collision suffixes tried before giving up. */
const maxCollisionTries = 1000;

export type UploadInput = {
  readonly name: string;
  readonly contentBase64: string;
  readonly folder?: string | undefined;
};

export type UploadResult = {
  readonly path: string;
  readonly bytes: number;
};

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

const issue = (path: readonly string[], message: string): InvalidParams =>
  new InvalidParams({ issues: [{ path: [...path], message }] });

// eslint-disable-next-line no-control-regex
const controlChar = /[\u0000-\u001f\u007f]/u;

/** Validates and sanitizes an uploaded file name into `{ stem, ext }`. */
function parseFileName(raw: string): { readonly stem: string; readonly ext: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || controlChar.test(trimmed)) {
    throw issue(["name"], "file name must be non-empty and contain no control characters.");
  }
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
    throw issue(["name"], "file name must not contain path separators or '..'.");
  }
  if (trimmed.startsWith(".")) {
    throw issue(["name"], "hidden dot files are not allowed.");
  }
  const ext = extname(trimmed).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    throw issue(
      ["name"],
      `unsupported file type ${ext || "(none)"}; allowed: .csv, .tsv, .json, .ndjson, .sqlite, .db.`,
    );
  }
  const rawStem = trimmed.slice(0, trimmed.length - ext.length);
  const sanitized = rawStem
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "")
    .replace(/-{2,}/gu, "-");
  if (sanitized === "" || sanitized.includes("..")) {
    throw issue(["name"], "file name has no usable characters.");
  }
  return { stem: sanitized, ext };
}

/** Validates the relative destination folder inside the workspace (default `data`). */
function parseFolder(raw: string | undefined): readonly string[] {
  if (raw === undefined) return ["data"];
  const trimmed = raw.trim();
  if (trimmed === "" || controlChar.test(trimmed)) {
    throw issue(["folder"], "folder must be non-empty and contain no control characters.");
  }
  if (
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.includes("\\") ||
    /^[A-Za-z]:/u.test(trimmed)
  ) {
    throw issue(["folder"], "folder must be a relative POSIX path inside the workspace.");
  }
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === ".." || segment.startsWith(".")) {
      throw issue(["folder"], `invalid folder segment ${JSON.stringify(segment)}.`);
    }
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u.test(segment)) {
      throw issue(["folder"], `folder segment ${JSON.stringify(segment)} has unsafe characters.`);
    }
  }
  return segments;
}

/** Decodes base64 content while enforcing strict format and the 25 MiB byte ceiling. */
function decodeBase64(contentBase64: string): Buffer {
  const compact = contentBase64.replace(/\s+/gu, "");
  if (compact.length > maxBase64Chars) {
    throw issue(["contentBase64"], `file exceeds the ${String(maxUploadBytes)} byte upload limit.`);
  }
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(compact)) {
    throw issue(["contentBase64"], "contentBase64 is not valid base64.");
  }
  const bytes = Buffer.from(compact, "base64");
  if (bytes.length > maxUploadBytes) {
    throw issue(["contentBase64"], `file exceeds the ${String(maxUploadBytes)} byte upload limit.`);
  }
  return bytes;
}

/** Ensures every folder segment under `root` exists, is a real directory (not a symlink), and stays inside `root`. */
async function ensureSafeFolder(root: string, segments: readonly string[]): Promise<string> {
  const realRoot = await realpath(root);
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    await mkdir(current).catch((error: unknown) => {
      if (codeOf(error) !== "EEXIST") throw error;
    });
    const stats = await lstat(current);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw issue(["folder"], `destination folder ${segment} is a symlink or not a directory.`);
    }
  }
  const realTarget = await realpath(current);
  const rel = relative(realRoot, realTarget);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || rel === "") {
    throw issue(["folder"], "destination folder escapes the workspace.");
  }
  return current;
}

/** Refuses if an existing entry at `candidate` is a symlink; returns true if a non-symlink already occupies it. */
async function checkCandidate(candidate: string): Promise<boolean> {
  try {
    const stats = await lstat(candidate);
    if (stats.isSymbolicLink()) {
      throw issue(["name"], "refusing to write over or next to a symbolic link.");
    }
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

/** Writes `bytes` exclusively (`wx`), removing the partial file if the write fails. */
async function writeExclusive(path: string, bytes: Buffer): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, "wx", 0o644);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
  try {
    await handle.writeFile(bytes);
    return true;
  } catch (error) {
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}

/** Saves an uploaded data file inside `root` without overwriting existing files. */
export async function saveUploadedFile(root: string, input: UploadInput): Promise<UploadResult> {
  const { stem, ext } = parseFileName(input.name);
  const segments = parseFolder(input.folder);
  const bytes = decodeBase64(input.contentBase64);
  const dir = await ensureSafeFolder(root, segments);
  const folderRel = segments.join("/");
  for (let n = 1; n <= maxCollisionTries; n += 1) {
    const fileName = n === 1 ? `${stem}${ext}` : `${stem}-${String(n)}${ext}`;
    const fullPath = join(dir, fileName);
    const occupied = await checkCandidate(fullPath);
    if (occupied) continue;
    const wrote = await writeExclusive(fullPath, bytes);
    if (wrote) return { path: `${folderRel}/${fileName}`, bytes: bytes.length };
  }
  throw issue(["name"], `too many files already named ${stem}${ext} in ${folderRel}/.`);
}
