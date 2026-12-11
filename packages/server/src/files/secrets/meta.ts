// `.nimbo/secrets.json` as the daemon holds it: read when its identity (type, inode, mtime, size) changed, so a hand edit
// applies like one of `.env`; read as a regular file of at most 256 KiB without blocking. A file that cannot be read
// whole (not JSON, a FIFO, too large) applies nothing but the protection the last good read gave (`live: true`,
// `public: false`), and says so. Written by nimbo with every read-modify-write in order, atomically, never through a
// symbolic link, the file removed when nothing is left in it; the trust of the weakening flags changed with it.
import { statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import type { SecretMeta, TrustedFlags } from "@jsnb/core";
import {
  JsnbError,
  parseSecretsFile,
  secretsFileMaxBytes,
  secretsFileName,
  secretsFileText,
  unreadableWarning,
} from "@jsnb/core";

import { isSymbolicLink, writeAtomically } from "../atomicWrite.js";
import { readRegularFileSync } from "../regularFile.js";
import { inOrder } from "../writeQueue.js";
import type { Trust, TrustChange } from "./trust.js";

type MetaRead = {
  readonly entries: ReadonlyMap<string, SecretMeta>;
  readonly warnings: readonly string[];
  /** The file could not be read whole: nimbo does not write over it. */
  readonly unreadable: boolean;
  readonly trusted: TrustedFlags;
};

/** What a write puts in place of the entries, for the `.env` names given. */
export type MetaWrite = {
  readonly entries: ReadonlyMap<string, SecretMeta>;
  readonly names: readonly string[];
  readonly trust: readonly TrustChange[];
};

export type SecretsMeta = {
  /** The entries as last read, and the trust. */
  readonly read: () => MetaRead;
  /** Looks at the file now (a stat, a read when its identity changed). */
  readonly look: () => void;
  /** Grows each time the read or the trust changes. */
  readonly version: () => number;
  /** Reads the file afresh, then writes what `next` makes of it; one update at a time. */
  readonly update: <T>(next: (read: MetaRead) => MetaWrite & { readonly answer: T }) => Promise<T>;
  /** Changes the trust alone, the file as it is. */
  readonly trust: (changes: readonly TrustChange[]) => Promise<void>;
};

type Where = { readonly path: string; readonly reason: string };

/** `.nimbo/secrets.json` cannot be written by the daemon (a symbolic link, a file it could not read whole). */
class SecretsFileUnusable extends JsnbError {
  declare readonly data: Where;
  constructor(data: Where) {
    super({
      name: "SecretsFileUnusable",
      message: `${data.path} cannot be written: ${data.reason}. Edit it by hand.`,
      data,
    });
  }
}

function identityOf(path: string): string {
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    return stats ? [stats.isFile(), stats.ino, stats.mtimeMs, stats.size].join(":") : "missing";
  } catch (error) {
    return `unreadable:${error instanceof Error ? error.message : String(error)}`;
  }
}

/** What of `entries` protects. */
const protectiveOf = (entries: ReadonlyMap<string, SecretMeta>): Map<string, SecretMeta> =>
  new Map(
    [...entries].flatMap(([name, meta]) => {
      const kept: SecretMeta = {
        ...(meta.live === true ? { live: true } : {}),
        ...(meta.public === false ? { public: false } : {}),
      };
      return Object.keys(kept).length > 0 ? [[name, kept] as const] : [];
    }),
  );

/** The flags file of the workspace whose `.nimbo/` is `jsnbDir`, read once now, with the person's trust. */
export function openSecretsMeta(jsnbDir: string, trust: Trust): SecretsMeta {
  const path = join(jsnbDir, secretsFileName);
  let seen: string | undefined;
  let lastGood: ReadonlyMap<string, SecretMeta> = new Map();
  let current: Omit<MetaRead, "trusted"> = { entries: new Map(), warnings: [], unreadable: false };
  let version = 0;
  const look = (): void => {
    const identity = identityOf(path);
    if (identity === seen) return;
    seen = identity;
    version += 1;
    const read = readRegularFileSync(path, secretsFileMaxBytes);
    if (read.kind === "missing") {
      lastGood = new Map();
      current = { entries: lastGood, warnings: [], unreadable: false };
      return;
    }
    const parsed =
      read.kind === "read"
        ? parseSecretsFile(read.text)
        : {
            entries: new Map<string, SecretMeta>(),
            warnings: [unreadableWarning(read.reason)],
            malformed: true,
          };
    if (parsed.malformed) {
      current = { entries: protectiveOf(lastGood), warnings: parsed.warnings, unreadable: true };
    } else {
      lastGood = parsed.entries;
      current = { entries: parsed.entries, warnings: parsed.warnings, unreadable: false };
    }
  };
  look();
  const read = (): MetaRead => ({ ...current, trusted: trust.trusted() });
  return {
    read,
    look,
    version: () => version,
    update: (next) =>
      inOrder(path, async () => {
        look();
        const before = read();
        if (before.unreadable)
          throw new SecretsFileUnusable({
            path,
            reason:
              "it could not be read (see the warning), and writing it would lose what it holds",
          });
        const { entries, names, trust: changes, answer } = next(before);
        if (await isSymbolicLink(path))
          throw new SecretsFileUnusable({
            path,
            reason: "it is a symbolic link, which nimbo does not write through",
          });
        const text = secretsFileText(entries, names);
        if (text === undefined) await rm(path, { force: true });
        else await writeAtomically(path, text, { mode: 0o644 });
        await trust.change(changes);
        version += 1;
        look();
        return answer;
      }),
    trust: async (changes) => {
      await trust.change(changes);
      version += 1;
    },
  };
}
