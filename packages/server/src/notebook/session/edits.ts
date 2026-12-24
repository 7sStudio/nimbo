// The cell edits on a session: add (an explicit id must be unused), update (source, type, meta merged;
// `meta.lastEdit` stamped from the connection when the code changed; a null key removed), revert and mark
// reviewed (an agent's edits no one reviewed yet), move and delete; each emits its event, recomputes the stale flags
// (cells.stale when they changed) and schedules the autosave.
import type { CellId, CellType, FileEditInfo, ReviewChange, Reviewed, StaleMap } from "@jsnb/core";
import {
  actorOf,
  afterDelete,
  afterEdit,
  changeAt,
  decideChange,
  FileCellMeta,
  InvalidParams,
  isPlainTextNotebook,
  isTransientMetaKey,
  reviewChanges,
  textHash,
} from "@jsnb/core";

import { writeSidecarState } from "../../files/notebooks/sidecarState.js";
import { analysisOf } from "./analysis.js";
import { announce, snapshotOf, touched } from "./changes.js";
import type { SessionContext } from "./context.js";
import type { Editor } from "./provenance.js";
import { reviewed, stamped } from "./provenance.js";
import type { CellRecord } from "./records.js";
import { disposeUnclient, disposeUnserved } from "./runs/disposeDeleted.js";
import { keepDeleted, restoreDeleted } from "./undone.js";

/** As cell.add's parsed input carries it (an absent key may be undefined). */
export type AddCell = {
  readonly type: CellType;
  readonly source: string;
  readonly after?: CellId | null | undefined;
  readonly id?: CellId | undefined;
};

/** As cell.update's parsed input carries it. */
export type UpdateCell = {
  readonly cell: CellId;
  readonly source?: string | undefined;
  /** The textHash of the source the edit was made on. */
  readonly base?: string | undefined;
  readonly type?: CellType | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
};

/** A state a review went through as its changes were undone one by one: the editor's undo and redo come back to it. */
type Passed = Pick<CellRecord, "source" | "type"> & { readonly lastEdit: FileEditInfo | undefined };

const passedLimit = 20;
const passedOf = new WeakMap<SessionContext, Map<CellId, readonly Passed[]>>();

const passedBy = (context: SessionContext): Map<CellId, readonly Passed[]> => {
  const known = passedOf.get(context) ?? new Map<CellId, readonly Passed[]>();
  passedOf.set(context, known);
  return known;
};

const passed = ({ source, type, meta }: CellRecord): Passed => ({
  source,
  type,
  lastEdit: meta.lastEdit,
});

/** Notes the states of `cell` around an undone change. */
function notePassed(context: SessionContext, cell: CellId, states: readonly Passed[]): void {
  const all = passedBy(context);
  all.set(cell, [...(all.get(cell) ?? []), ...states].slice(-passedLimit));
}

/** The user's edit put the cell back in a state its review went through: its stamp then, so what was open is open. */
const recalled = (context: SessionContext, record: CellRecord): Passed | undefined =>
  passedBy(context)
    .get(record.id)
    ?.findLast(({ source, type }) => source === record.source && type === record.type);

/** Whether the cell's code is one its review went through, come back with the review it had. */
export const isRecalled = (context: SessionContext, cell: CellId): boolean => {
  const record = context.cells.get(cell);
  const state = record === undefined ? undefined : recalled(context, record);
  return state !== undefined && state.lastEdit === record?.meta.lastEdit;
};

/** Sets the stale flags and emits cells.stale (the whole list) when the set changed. */
export function restale(context: SessionContext, next: StaleMap): void {
  if (context.cells.setStale(next))
    context.emit("cells.stale", { cells: context.cells.staleCells() });
}

/** A cell id the notebook does not use yet. */
function freshId(context: SessionContext): CellId {
  let id = context.ids.cell();
  while (context.cells.get(id)) id = context.ids.cell();
  return id;
}

export function addCell(context: SessionContext, input: AddCell, editor: Editor): CellRecord {
  const record: CellRecord = {
    id: input.id ?? freshId(context),
    type: input.type,
    source: input.source,
    // a new cell's code was empty before: an agent's cell waits for review like any of its edits
    meta: {
      lastEdit: stamped(undefined, editor, context.now().toISOString(), {
        before: { source: "", type: input.type },
        after: input,
      }),
    },
    extra: {},
    analysis: analysisOf(input.type, input.source),
    status: "idle",
    last: undefined,
  };
  context.cells.insert(record, input.after);
  const stale =
    input.id === undefined
      ? context.cells.stale()
      : restoreDeleted(context, record, context.cells.stale());
  context.emit("cell.added", { cell: context.cells.api(record) });
  announce(context, { editor, cell: record.id, before: null, after: snapshotOf(record) });
  restale(context, afterEdit(context.cells.graph(), stale, record.id));
  context.autosave.touched();
  return record;
}

/** The cell's meta with the update merged in: a key sent as `null` is removed; the result is parsed
 * again so the record keeps the API's shape. */
function mergedMeta(current: CellRecord["meta"], update: UpdateCell["meta"]): CellRecord["meta"] {
  const merged = { ...current, ...update };
  const kept = Object.entries(merged).filter(([, value]) => value !== null);
  return FileCellMeta.parse(Object.fromEntries(kept));
}

/** A cell switched away from server or client: its routes and timers end in the kernel, its listeners and timers in
 * the page (a no-op when it is still what it was). */
function disposeSwitched(context: SessionContext, was: CellType, cell: CellId): void {
  if (was === "server") void disposeUnserved(context, cell);
  if (was === "client") void disposeUnclient(context, cell);
}

function isTransientOnlyUpdate(input: UpdateCell, code: boolean): boolean {
  if (code || input.meta === undefined) return false;
  const keys = Object.keys(input.meta);
  return keys.length > 0 && keys.every(isTransientMetaKey);
}

/** Persists UI/review metadata to the `.nimbo.ts` sidecar and clears UI dirty state when the notebook itself is clean. */
function persistSidecar(context: SessionContext): void {
  void writeSidecarState(context.root, context.ref, context.cells.list())
    .then(() => {
      const state = context.autosave.state();
      if (!state.dirty && !state.conflict) {
        context.emit("notebook.saved", {
          savedAt: state.savedAt ?? context.now().toISOString(),
        });
      }
    })
    .catch((error: unknown) => {
      context.log.warn({ err: error }, "could not persist notebook UI state");
    });
}

/** `open` is the stamp of a review the edit leaves open: undoing one change of an agent's edit is no edit of the rest. */
export function updateCell(
  context: SessionContext,
  input: UpdateCell,
  editor: Editor,
  open?: FileEditInfo,
): CellRecord {
  const record = context.cells.require(input.cell);
  const before = context.cells.graph();
  const code =
    (input.source !== undefined && input.source !== record.source) ||
    (input.type !== undefined && input.type !== record.type);
  const was = snapshotOf(record);
  record.source = input.source ?? record.source;
  record.type = input.type ?? record.type;
  record.meta = mergedMeta(record.meta, input.meta);
  // the stamp says who last changed the code: a preference (collapse, a pinned query) leaves it alone
  if (code) {
    const at = context.now().toISOString();
    const back = actorOf(editor) === "user" ? recalled(context, record) : undefined;
    const lastEdit =
      open ??
      back?.lastEdit ??
      stamped(record.meta.lastEdit, editor, at, { before: was, after: record });
    record.meta = { ...record.meta, lastEdit };
    record.analysis = analysisOf(record.type, record.source);
  }
  context.emit("cell.updated", { cell: context.cells.api(record) });
  disposeSwitched(context, was.type, record.id);
  if (code) {
    announce(context, { editor, cell: record.id, before: was, after: snapshotOf(record) });
    const old = afterEdit(before, context.cells.stale(), record.id);
    restale(context, afterEdit(context.cells.graph(), old, record.id));
    context.hooks.edited(record.id, before);
  }
  if (!code && (record.meta.title !== was.meta.title || record.meta.manual !== was.meta.manual))
    touched(context, editor);
  if (isPlainTextNotebook(context.ref) && isTransientOnlyUpdate(input, code)) {
    persistSidecar(context);
  } else {
    context.autosave.touched();
  }
  return record;
}

/** cell.revert: the code from before the agent edits no one reviewed is put back as an edit by `editor` (stamped as any
 * edit, dependents stale); a cell with none is left as it is. */
export function revertCell(context: SessionContext, cell: CellId, editor: Editor): CellRecord {
  const record = context.cells.require(cell);
  const review = record.meta.lastEdit?.review;
  if (review === undefined) return record;
  const { previousSource: source, previousType: type } = review;
  return updateCell(context, { cell, source, type }, editor);
}

/** Sets the stamp of a cell whose code stays as it is. */
function restamp(context: SessionContext, record: CellRecord, lastEdit: FileEditInfo): CellRecord {
  record.meta = { ...record.meta, lastEdit };
  context.emit("cell.updated", { cell: context.cells.api(record) });
  if (isPlainTextNotebook(context.ref)) {
    persistSidecar(context);
  } else {
    context.autosave.touched();
  }
  return record;
}

/** cell.markReviewed: the code stays and its stamp loses the review; a cell with none is left as it is. */
export function markReviewed(context: SessionContext, cell: CellId): CellRecord {
  const record = context.cells.require(cell);
  const edit = record.meta.lastEdit;
  if (edit?.review === undefined) return record;
  passedBy(context).delete(cell);
  return restamp(context, record, reviewed(edit));
}

/** The code of an edit no one reviewed was put back by undoing a later one: it is still to review, as it was. */
export function reopenReview(
  context: SessionContext,
  cell: CellId,
  edit: FileEditInfo,
): CellRecord {
  const record = context.cells.require(cell);
  if (edit.review === undefined) return record;
  const { previousSource, previousType } = edit.review;
  return restamp(context, record, { ...reviewed(edit), review: { previousSource, previousType } });
}

/** As cell.reviewChange's parsed input carries it. */
export type ReviewChangeInput = {
  readonly cell: CellId;
  readonly line: number;
  readonly decision: "keep" | "undo";
  readonly base?: string | undefined;
};

/** cell.reviewChange: one change of the agent edits no one reviewed is kept (it joins the code before) or undone (its
 * lines go back, an edit by `editor`); the review stays open while others are left. */
export function reviewChange(
  context: SessionContext,
  { cell, line, decision, base }: ReviewChangeInput,
  editor: Editor,
): CellRecord {
  const record = context.cells.require(cell);
  if (base !== undefined && base !== textHash(record.source))
    throw new InvalidParams({
      issues: [{ path: ["base"], message: "The cell's code changed since; read it again." }],
    });
  const edit = record.meta.lastEdit;
  if (edit?.review === undefined) return record;
  const { previousSource, previousType } = edit.review;
  const next: Reviewed | null = decideChange(
    { previousSource, source: record.source },
    line,
    decision,
  );
  if (next === null) return record;
  const changeKept = changeAt(reviewChanges(previousSource, record.source), line);
  // a type the agent changed too is still to review once every line is settled
  const open =
    next.previousSource === next.source && previousType === record.type
      ? undefined
      : { ...edit, review: { previousSource: next.previousSource, previousType } };
  if (decision === "keep") {
    keepInPassed(context, cell, changeKept);
    return restamp(context, record, open ?? reviewed(edit));
  }
  const before = passed(record);
  const done = updateCell(context, { cell, source: next.source }, editor, open);
  notePassed(context, cell, [before, passed(done)]);
  return done;
}

/** A change kept is kept in the states the review went through as well: coming back to one does not open it again. */
function keepInPassed(context: SessionContext, cell: CellId, kept: ReviewChange | undefined): void {
  const all = passedBy(context);
  const states = all.get(cell);
  if (states === undefined) return;
  const text = ({ removed, added }: ReviewChange): string => JSON.stringify([removed, added]);
  all.set(
    cell,
    states.map((state) => {
      const { lastEdit, source } = state;
      if (lastEdit?.review === undefined || kept === undefined) return state;
      const { previousSource, previousType } = lastEdit.review;
      const same = reviewChanges(previousSource, source).find((each) => text(each) === text(kept));
      const next =
        same === undefined ? null : decideChange({ previousSource, source }, same.line, "keep");
      if (next === null) return state;
      const review = { previousSource: next.previousSource, previousType };
      return { ...state, lastEdit: { ...lastEdit, review } };
    }),
  );
}

export function moveCell(
  context: SessionContext,
  cell: CellId,
  after: CellId | null,
  editor: Editor,
): readonly CellId[] {
  context.cells.move(cell, after);
  const order = context.cells.order();
  context.emit("cell.moved", { order: [...order] });
  touched(context, editor);
  context.autosave.touched();
  return order;
}

export function deleteCell(context: SessionContext, cell: CellId, editor: Editor): void {
  const before = context.cells.graph();
  const was = snapshotOf(context.cells.require(cell));
  const previous = context.cells.order()[context.cells.order().indexOf(cell) - 1] ?? null;
  keepDeleted(context, before, context.cells.require(cell));
  context.hooks.deleting(cell);
  context.cells.remove(cell);
  context.emit("cell.deleted", { cell });
  announce(context, { editor, cell, before: was, after: null, previous });
  restale(context, afterDelete(before, context.cells.stale(), cell));
  context.autosave.touched();
}
