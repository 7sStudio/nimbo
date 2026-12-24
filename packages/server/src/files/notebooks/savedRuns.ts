// The last run of each cell of a `.nimbo.ts`, kept under `.nimbo/state/<hash>.outputs.json` (gitignored, redacted), so
// the notebook opens with its outputs while its file stays plain code.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { CellId } from "@jsnb/core";
import { SavedRun } from "@jsnb/core";
import { z } from "zod";

import { writeAtomically } from "../atomicWrite.js";
import { inOrder } from "../writeQueue.js";

const fileOf = (root: string, ref: string): string => {
  const digest = createHash("sha256").update(ref).digest("hex").slice(0, 16);
  return join(root, ".nimbo", "state", `${digest}.outputs.json`);
};

/** A kept run with the textHash of the code it belongs to: other code, edited while the notebook was closed, has none. */
export type KeptRun = { readonly code: string; readonly run: SavedRun };
export type KeptRuns = ReadonlyMap<CellId, KeptRun>;

const File = z.object({ cells: z.record(z.string(), z.unknown()) });
const Entry = z.object({ code: z.string(), run: SavedRun });

/** The runs kept for `ref`; none when there is no file, or for an entry that cannot be read. */
export async function readKeptRuns(root: string, ref: string): Promise<KeptRuns> {
  const kept = new Map<CellId, KeptRun>();
  try {
    const { cells } = File.parse(JSON.parse(await readFile(fileOf(root, ref), "utf8")));
    for (const [id, value] of Object.entries(cells)) {
      const entry = Entry.safeParse(value);
      if (entry.success) kept.set(id, entry.data);
    }
  } catch {
    return kept; // nothing kept yet, or a file no one can read: the notebook opens without outputs
  }
  return kept;
}

export async function writeKeptRuns(root: string, ref: string, runs: KeptRuns): Promise<void> {
  const path = fileOf(root, ref);
  await inOrder(path, async () => {
    if (runs.size === 0) {
      await rm(path, { force: true });
      return;
    }
    await mkdir(dirname(path), { recursive: true });
    const text = JSON.stringify({ version: 1, notebook: ref, cells: Object.fromEntries(runs) });
    await writeAtomically(path, `${text}\n`, { mode: 0o600, durable: false });
  });
}

/** The kept runs follow a renamed notebook. */
export const moveKeptRuns = (root: string, from: string, to: string): Promise<void> =>
  inOrder(fileOf(root, from), () =>
    rename(fileOf(root, from), fileOf(root, to)).catch(() => undefined),
  );

export const removeKeptRuns = (root: string, ref: string): Promise<void> =>
  inOrder(fileOf(root, ref), () => rm(fileOf(root, ref), { force: true }));
