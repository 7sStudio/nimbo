// The outputs an update's restart carries over, since outputs live in the daemon's memory unless the notebook file
// saves them: before the old daemon closes its notebooks, each open notebook whose file does not save outputs gets
// `.jsnb/update-outputs-<id>.json` (`<id>` the first 16 hex digits of the sha256 of its ref), created 0600 and written
// atomically, never through a link: the last finished run of each cell, with the type and code that ran, redacted as
// any file nimbo writes. The daemon the restart starts (or the old version's again, when the new one does not start)
// reads them before it opens anything, keeps those of the notebooks it was asked to open again, and gives each run
// back once, when that notebook opens; the files are deleted once the daemon listens, used or not, so a daemon that
// fails before then leaves them to the one that takes its place. A daemon started otherwise reads none and deletes
// them all.
import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { CellType, SavedRun } from "@jsnb/core";
import { z } from "zod";

import { writeAtomically } from "../atomicWrite.js";
import { maxNotebookBytes } from "../notebooks/notebookFile.js";
import { readRegularFile } from "../regularFile.js";

type Say = (fields: Readonly<Record<string, unknown>>, message: string) => void;
/** The daemon log's levels these use. */
type Log = { readonly warn: Say; readonly info: Say };

/** A cell's run as carried: the type and code that ran it, and the run as a notebook file saves it. */
export type CarriedCell = {
  readonly type: CellType;
  readonly source: string;
  readonly run: SavedRun;
};

export type CarriedNotebook = {
  readonly notebook: string;
  readonly cells: Readonly<Record<string, CarriedCell>>;
};

const CarriedFile = z.object({
  version: z.literal(1),
  notebook: z.string(),
  cells: z.record(z.string(), z.object({ type: CellType, source: z.string(), run: SavedRun })),
});

const prefix = "update-outputs-";
const pattern = /^update-outputs-[0-9a-f]{16}\.json$/u;

/** The hand-over file's name for the notebook `ref`. */
const nameOf = (ref: string): string =>
  `${prefix}${createHash("sha256").update(ref).digest("hex").slice(0, 16)}.json`;

/** A notebook's outputs are a program's results, never this large: what a notebook file may hold. */
const maxBytes = maxNotebookBytes;

/** The file's text, the cells in order until the next would pass `maxBytes`; how many were left out. */
function textOf(carried: CarriedNotebook): { readonly text: string; readonly left: number } {
  const head = JSON.stringify({ version: 1, notebook: carried.notebook, cells: {} });
  let size = Buffer.byteLength(head);
  const kept: Record<string, CarriedCell> = {};
  let left = 0;
  for (const [id, cell] of Object.entries(carried.cells)) {
    const bytes = Buffer.byteLength(JSON.stringify({ [id]: cell }));
    if (size + bytes > maxBytes) {
      left += 1;
      continue;
    }
    size += bytes;
    kept[id] = cell;
  }
  return { text: JSON.stringify({ version: 1, notebook: carried.notebook, cells: kept }), left };
}

/** Writes each notebook's hand-over in `.jsnb/` (`dir`); a write that fails is logged, never thrown. */
export async function writeCarried(
  dir: string,
  notebooks: readonly CarriedNotebook[],
  log: Log,
): Promise<void> {
  await Promise.all(
    notebooks.map(async (carried) => {
      const path = join(dir, nameOf(carried.notebook));
      try {
        const { text, left } = textOf(carried);
        if (left > 0)
          log.warn(
            { notebook: carried.notebook, cells: left },
            "outputs too large to carry over the update's restart are left out",
          );
        // removed first, so the file is new and takes 0600 whatever was at its name
        await rm(path, { force: true });
        await writeAtomically(path, text, { mode: 0o600 });
      } catch (error) {
        log.warn(
          { err: error, notebook: carried.notebook },
          "the outputs could not be kept for the update's restart",
        );
      }
    }),
  );
}

export type CarriedOutputs = {
  /** The runs carried for `ref`, given once. */
  readonly take: (ref: string) => CarriedNotebook["cells"] | undefined;
  /** Deletes every hand-over file found at the start. */
  readonly discard: () => Promise<void>;
};

/** Reads the hand-over files of `.jsnb/` (`dir`): those of `reopen`, the notebooks an update's restart asked this
 * daemon to open again; any other is stale, and one that cannot be used is logged. None is deleted before `discard`. */
export async function readCarried(
  dir: string,
  reopen: readonly string[],
  log: Log,
): Promise<CarriedOutputs> {
  const names = (await readdir(dir).catch(() => [])).filter((name) => pattern.test(name));
  const kept = new Map<string, CarriedNotebook["cells"]>();
  const wanted = new Map(reopen.map((ref) => [nameOf(ref), ref]));
  for (const name of names) {
    const path = join(dir, name);
    const ref = wanted.get(name);
    if (ref === undefined) {
      log.info({ file: path }, "outputs left by an earlier update's restart are removed, not used");
      continue;
    }
    const read = await readRegularFile(path, maxBytes, { follow: false });
    if (read.kind !== "read") {
      if (read.kind === "refused")
        log.warn(
          { file: path, reason: read.reason },
          "the outputs carried over the update are not read",
        );
      continue;
    }
    let parsed: z.infer<typeof CarriedFile> | undefined;
    try {
      parsed = CarriedFile.parse(JSON.parse(read.text));
    } catch {
      log.warn(
        { file: path },
        "the outputs carried over the update are not in their format: removed",
      );
      continue;
    }
    if (parsed.notebook !== ref) {
      log.warn(
        { file: path, notebook: ref },
        "the outputs carried over the update name another notebook: removed",
      );
      continue;
    }
    kept.set(ref, parsed.cells);
  }
  return {
    take: (ref) => {
      const cells = kept.get(ref);
      kept.delete(ref);
      return cells;
    },
    discard: async () => {
      await Promise.all(
        names.map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)),
      );
    },
  };
}
