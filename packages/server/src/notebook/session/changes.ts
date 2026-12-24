// Who changed which cell's code, and from what to what: heard by whoever has to tell one editor's changes from
// another's (the live agent, whose turn is undone without the edits the user made meanwhile).
import type { CellId, CellType } from "@jsnb/core";
import { CellMeta } from "@jsnb/core";

import type { SessionContext } from "./context.js";
import type { Editor } from "./provenance.js";
import type { CellRecord } from "./records.js";

export type CellSnapshot = {
  readonly id: CellId;
  readonly type: CellType;
  readonly source: string;
  /** Without `lastEdit`: a cell put back is a new edit. */
  readonly meta: CellMeta;
};

export type CellChange = {
  readonly editor: Editor;
  readonly cell: CellId;
  /** Null for a cell just added. */
  readonly before: CellSnapshot | null;
  /** Null for a cell just deleted. */
  readonly after: CellSnapshot | null;
  /** The cell a deleted one followed, null for the first. */
  readonly previous?: CellId | null;
};

type Heard = (change: CellChange) => void;

const listeners = new WeakMap<SessionContext, Set<Heard>>();
const touchListeners = new WeakMap<SessionContext, Set<(editor: Editor) => void>>();

/** Hears that `editor` changed something of what the file keeps of the cells: code, order, a title; once it did. */
export function onTouch(context: SessionContext, heard: (editor: Editor) => void): () => void {
  const all = touchListeners.get(context) ?? new Set();
  touchListeners.set(context, all);
  all.add(heard);
  return () => {
    all.delete(heard);
  };
}

export function touched(context: SessionContext, editor: Editor): void {
  for (const heard of touchListeners.get(context) ?? []) heard(editor);
}

export const snapshotOf = ({ id, type, source, meta }: CellRecord): CellSnapshot => ({
  id,
  type,
  source,
  meta: CellMeta.parse({ ...meta, lastEdit: undefined }),
});

export function onChange(context: SessionContext, heard: Heard): () => void {
  const all = listeners.get(context) ?? new Set();
  listeners.set(context, all);
  all.add(heard);
  return () => {
    all.delete(heard);
  };
}

export function announce(context: SessionContext, change: CellChange): void {
  for (const heard of listeners.get(context) ?? []) heard(change);
  touched(context, change.editor);
}

/** The changes another program made in the file, once the session took them: `before` as its cells were. */
export function announceFileChanges(
  context: SessionContext,
  before: readonly CellSnapshot[],
): void {
  const editor: Editor = { client: "file" };
  const was = new Map(before.map((cell) => [cell.id, cell]));
  for (const record of context.cells.list()) {
    const old = was.get(record.id) ?? null;
    was.delete(record.id);
    if (old?.source === record.source && old.type === record.type) continue;
    announce(context, { editor, cell: record.id, before: old, after: snapshotOf(record) });
  }
  for (const cell of was.values()) {
    const previous = before[before.indexOf(cell) - 1]?.id ?? null;
    announce(context, { editor, cell: cell.id, before: cell, after: null, previous });
  }
}
