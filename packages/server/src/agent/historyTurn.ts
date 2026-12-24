// What a chat turn did, told from the versions it made, for undoing a turn the chat no longer has the notebook of: the
// same journal the live turn keeps, played again.
import type { CellId, CellMeta } from "@jsnb/core";

import { createTurnJournal } from "./journal.js";
import type { AfterCellStamp, CellSnapshotEntry, TurnCheckpoint } from "./persist.js";
import type { HistoryStore, StoredCell } from "../notebook/history/service.js";

const metaOf = ({ title, manual }: StoredCell): CellMeta => ({
  ...(title === undefined ? {} : { title }),
  ...(manual ? { manual } : {}),
});

const entryOf = (cell: StoredCell): CellSnapshotEntry => ({
  id: cell.id,
  type: cell.type,
  source: cell.source,
  meta: metaOf(cell),
  ...(cell.form === "whole" ? {} : { redacted: true }),
});

/** Undefined when history has nothing of `run`, or no longer the notebook as the turn found it. */
export function turnCheckpoint(
  store: HistoryStore,
  notebook: number,
  run: string,
): TurnCheckpoint | undefined {
  const versions = store.ofRun(notebook, run);
  const [first] = versions;
  const last = versions.at(-1);
  const start = first === undefined ? null : store.previous(notebook, first.id);
  if (last === undefined || start === null) return undefined;
  const journal = createTurnJournal(store.cells(start).map(entryOf), false);
  const stamps = new Map<CellId, AfterCellStamp>();
  for (const version of versions) {
    const previous = store.previous(notebook, version.id);
    const before = previous === null ? [] : store.cells(previous);
    const after = store.cells(version.id);
    for (const { cell } of store.changes(version.id)) {
      const at = before.findIndex((each) => each.id === cell);
      const was = before[at];
      const now = after.find((each) => each.id === cell);
      journal.record({
        editor: { client: "mcp" },
        cell,
        before: was === undefined ? null : entryOf(was),
        after: now === undefined ? null : entryOf(now),
        previous: before[at - 1]?.id ?? null,
      });
      if (now === undefined) stamps.delete(cell);
      else stamps.set(cell, { hash: now.stamp, type: now.type });
    }
  }
  const checkpoint = journal.checkpoint()?.checkpoint;
  if (checkpoint === undefined) return undefined;
  followUndone(store, notebook, last.id, stamps);
  const afterStamps = Object.fromEntries(
    Object.keys(checkpoint.afterStamps ?? {}).flatMap((cell) => {
      const stamp = stamps.get(cell);
      return stamp === undefined ? [] : [[cell, stamp] as const];
    }),
  );
  return { ...checkpoint, afterStamps };
}

/** Changes of the turn undone one by one since: the cell they left is still the turn's to undo. */
function followUndone(
  store: HistoryStore,
  notebook: number,
  after: number,
  stamps: Map<CellId, AfterCellStamp>,
): void {
  const settled = new Set<CellId>();
  /** The codes of each cell that are the turn's, in part or whole: an undo taken back comes back to one. */
  const ends = new Map([...stamps].map(([cell, { hash }]) => [cell, new Set([hash])]));
  for (const version of store.after(notebook, after)) {
    const cells = store.cells(version.id);
    for (const { cell } of store.changes(version.id)) {
      const now = cells.find((each) => each.id === cell);
      const back = now !== undefined && ends.get(cell)?.has(now.stamp) === true;
      if (
        now !== undefined &&
        stamps.has(cell) &&
        (back || (version.kind === "undo" && !settled.has(cell)))
      ) {
        stamps.set(cell, { hash: now.stamp, type: now.type });
        ends.set(cell, new Set([...(ends.get(cell) ?? []), now.stamp]));
        settled.delete(cell);
      } else settled.add(cell);
    }
  }
}
