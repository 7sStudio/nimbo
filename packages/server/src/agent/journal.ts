// What an agent's turn did to the notebook, change by change: only the changes the agent made, each with the code it
// replaced, so undoing the turn leaves alone what the user wrote meanwhile.
import type { CellId } from "@jsnb/core";
import { actorOf, textHash } from "@jsnb/core";

import type { CellChange, CellSnapshot } from "../notebook/session/changes.js";
import type { AfterCellStamp, CellSnapshotEntry, TurnCheckpoint } from "./persist.js";

type Entry = {
  before: CellSnapshot | null;
  after: CellSnapshot | null;
  /** The cell it followed when the agent deleted it. */
  previous: CellId | null;
};

export type TurnJournal = {
  readonly record: (change: CellChange) => void;
  /** Part of what the agent did to a cell was undone, or put back, by the user while the turn runs: `was` is the code
   * the cell had until then. What the turn left there is the code it has now. */
  readonly follow: (cell: CellId, was: string, now: string) => void;
  /** The cells the agent changed for good, and what undoing it needs; undefined when it changed none. */
  readonly checkpoint: () =>
    { readonly changedCells: readonly CellId[]; readonly checkpoint: TurnCheckpoint } | undefined;
};

const same = (a: CellSnapshot | null, b: CellSnapshot | null): boolean =>
  a === b || (a !== null && b !== null && a.source === b.source && a.type === b.type);

const stampOf = (cell: CellSnapshot): AfterCellStamp => ({
  hash: textHash(cell.source),
  type: cell.type,
});

/** `start` is the notebook as the turn found it; `writesFiles` when the agent may edit the notebook's file itself. */
export function createTurnJournal(
  start: readonly CellSnapshotEntry[],
  writesFiles: boolean,
): TurnJournal {
  const entries = new Map<CellId, Entry>();
  const byAgent = ({ editor }: CellChange): boolean =>
    editor.client === "file" ? writesFiles : actorOf(editor) === "agent";

  return {
    record: (change) => {
      if (!byAgent(change)) return;
      const entry = entries.get(change.cell);
      // the user changed the cell since the agent's last edit of it: theirs is what an undo goes back to
      const before = entry !== undefined && same(entry.after, change.before) ? entry : change;
      entries.set(change.cell, {
        before: before.before,
        after: change.after,
        previous: change.previous ?? null,
      });
    },
    follow: (cell, was, now) => {
      const entry = entries.get(cell);
      if (entry?.after?.source === was) entry.after = { ...entry.after, source: now };
    },
    checkpoint: () => {
      const addedIds: CellId[] = [];
      const editedIds: CellId[] = [];
      const deletedIds: CellId[] = [];
      const afterStamps: Record<CellId, AfterCellStamp> = {};
      const beforeCells = [...start];
      for (const [id, { before, after, previous }] of entries) {
        if (same(before, after)) continue;
        if (after !== null) afterStamps[id] = stampOf(after);
        if (before === null) {
          addedIds.push(id);
          continue;
        }
        (after === null ? deletedIds : editedIds).push(id);
        const at = beforeCells.findIndex((cell) => cell.id === id);
        const started = beforeCells[at];
        // still the code the turn found: the review it had then comes back with it
        const lastEdit =
          started !== undefined && same(started, before) ? started.meta.lastEdit : undefined;
        if (at !== -1)
          beforeCells[at] =
            lastEdit?.review === undefined
              ? before
              : { ...before, meta: { ...before.meta, lastEdit } };
        else {
          const follows = beforeCells.findIndex((cell) => cell.id === previous);
          beforeCells.splice(follows + 1, 0, before);
        }
      }
      const changedCells = [...addedIds, ...editedIds, ...deletedIds];
      if (changedCells.length === 0) return undefined;
      return {
        changedCells,
        checkpoint: { beforeCells, addedIds, editedIds, deletedIds, afterStamps },
      };
    },
  };
}
