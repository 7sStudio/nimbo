// The version of a workspace module the page imports: a hash of the identity (inode, size, modification time) of the
// module and of every workspace file it imports in turn, so the page loads it again under a new URL (`?v=<version>`)
// once any of them changed and keeps the instance it has while none did. A cell's own import asks for the module's
// latest version (`?latest`) and gets a module of one line that re-exports it under its versioned URL: the page loads
// that line anew each time, the module itself only when its version is new. What each file imports is kept by its
// identity, so an unchanged file is not transformed again to learn it.
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";

import type { Transformed } from "./bundle.js";
import { versionMark } from "./bundle.js";

type Scanned = Extract<Transformed, { ok: true }>;

/** What a file imports, as of its identity. */
type Known = {
  readonly identity: string;
  readonly links: readonly string[];
  readonly reads: readonly string[];
};

const identityOf = (path: string): Promise<string> =>
  stat(path).then(
    (stats) => `${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeMs)}`,
    () => "none", // gone: its import fails on its own
  );

/** The versions of workspace modules, from the transforms that `scan` makes (a refusal or a failure throws). */
export function createFreshness(scan: (real: string, signal: AbortSignal) => Promise<Scanned>) {
  const known = new Map<string, Known>();

  /** The file's transform, noting what it imports. */
  const scanned = async (real: string, signal: AbortSignal): Promise<Scanned> => {
    const identity = await identityOf(real);
    const made = await scan(real, signal);
    known.set(real, { identity, links: made.links, reads: made.reads });
    return made;
  };

  /** What the file imports, from what is known of it while it is unchanged. */
  const linksOf = async (real: string, signal: AbortSignal): Promise<Known> => {
    const identity = await identityOf(real);
    const held = known.get(real);
    if (held?.identity === identity) return held;
    const made = await scanned(real, signal);
    return { identity, links: made.links, reads: made.reads };
  };

  /** The version of the module `real`: every file it reaches, with its identity. */
  const versionOf = async (real: string, signal: AbortSignal): Promise<string> => {
    const seen = new Map<string, string>();
    const queue = [real];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (seen.has(file)) continue;
      const { identity, links, reads } = await linksOf(file, signal);
      seen.set(file, identity);
      for (const read of reads) if (!seen.has(read)) seen.set(read, await identityOf(read));
      queue.push(...links);
    }
    const lines = [...seen].map(([file, identity]) => `${file}\0${identity}`).sort();
    return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
  };

  /** The module's text with each relative import's version filled in. */
  const withVersions = async (made: Scanned, signal: AbortSignal): Promise<string> => {
    let text = made.text;
    for (const [at, link] of made.links.entries()) {
      text = text.replaceAll(versionMark(at), await versionOf(link, signal));
    }
    return text;
  };

  return { scanned, versionOf, withVersions };
}

/** The module a cell's import of `url` (a workspace module's /npm/ URL) loads: its exports under `?v=<version>`. */
export const latestModule = (url: string, version: string, hasDefault: boolean): string => {
  const target = JSON.stringify(`${url}?v=${version}`);
  return `export * from ${target};\n${hasDefault ? `export { default } from ${target};\n` : ""}`;
};
