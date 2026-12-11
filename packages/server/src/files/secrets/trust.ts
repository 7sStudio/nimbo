// Which weakening flags (`public`, `show`) the person set or accepted through nimbo, per workspace: a file in the user's
// config folder, `trust/<hash of the workspace's real path>.json`, never in the workspace, so a `.nimbo/secrets.json`
// that came with a cloned repository cannot vouch for itself. One file per workspace, so two daemons never write the
// same one. A file that cannot be read, or names another workspace, trusts nothing.
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import type { TrustedFlags, WeakeningFlag } from "@jsnb/core";
import { weakeningFlags } from "@jsnb/core";
import { z } from "zod";

import { writeAtomically } from "../atomicWrite.js";
import { readRegularFileSync } from "../regularFile.js";
import { inOrder } from "../writeQueue.js";

const TrustFile = z.object({
  root: z.string(),
  secrets: z.record(z.string(), z.array(z.enum(weakeningFlags))),
});

/** One flag of one secret trusted (`on`) or no longer. */
export type TrustChange = {
  readonly name: string;
  readonly flag: WeakeningFlag;
  readonly on: boolean;
};

export type Trust = {
  readonly trusted: () => TrustedFlags;
  /** Records the changes; one write at a time. */
  readonly change: (changes: readonly TrustChange[]) => Promise<void>;
};

/** Where the trust of the workspace at `root` (its real path) is kept. */
export const trustPathOf = (userConfigDir: string, root: string): string =>
  join(
    userConfigDir,
    "trust",
    `${createHash("sha256").update(root).digest("hex").slice(0, 32)}.json`,
  );

function readTrust(path: string, root: string): Map<string, Set<WeakeningFlag>> {
  const read = readRegularFileSync(path, 1024 * 1024);
  if (read.kind !== "read") return new Map();
  try {
    const parsed = TrustFile.safeParse(JSON.parse(read.text));
    if (!parsed.success || parsed.data.root !== root) return new Map();
    return new Map(
      Object.entries(parsed.data.secrets).map(([name, flags]) => [name, new Set(flags)]),
    );
  } catch {
    // not JSON: nothing trusted, and the next change writes it anew
    return new Map();
  }
}

/** The trust of the workspace at `root`, read once now. */
export function openTrust(userConfigDir: string, root: string): Trust {
  const path = trustPathOf(userConfigDir, root);
  const trusted = readTrust(path, root);
  return {
    trusted: () => trusted,
    change: (changes) =>
      inOrder(path, async () => {
        let changed = false;
        for (const { name, flag, on } of changes) {
          const flags = trusted.get(name) ?? new Set<WeakeningFlag>();
          if (flags.has(flag) === on) continue;
          changed = true;
          if (on) flags.add(flag);
          else flags.delete(flag);
          if (flags.size === 0) trusted.delete(name);
          else trusted.set(name, flags);
        }
        if (!changed) return;
        const secrets = Object.fromEntries(
          [...trusted]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([name, flags]) => [name, weakeningFlags.filter((flag) => flags.has(flag))]),
        );
        await mkdir(join(userConfigDir, "trust"), { recursive: true, mode: 0o700 });
        await writeAtomically(path, `${JSON.stringify({ root, secrets }, null, 2)}\n`, {
          mode: 0o600,
        });
      }),
  };
}
