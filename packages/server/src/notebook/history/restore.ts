// Bringing cells back as a version had them, through the session's own edits, so the kernel, the review marks, the
// autosave and every follower see a restore as they see any change. A cell whose kept code has a secret masked stays as
// it is, or deleted, comes back with *** in the secret's place; one too large to keep has nothing to come back with.
import type { CellId } from "@jsnb/core";
import { CellNotFound, textHash } from "@jsnb/core";

import type { StoredCell } from "../../files/history/store.js";
import type { Editor } from "../session/provenance.js";
import type { Session } from "../session/session.js";

export type Restored = { changed: CellId[]; kept: CellId[]; masked: CellId[] };

/** The nearest cell before `at` in `cells` that the notebook has now; null for none. */
function placeOf(
  cells: readonly StoredCell[],
  at: number,
  has: ReadonlySet<CellId>,
): CellId | null {
  for (let before = at - 1; before >= 0; before -= 1) {
    const cell = cells[before];
    if (cell !== undefined && has.has(cell.id)) return cell.id;
  }
  return null;
}

/** Puts the notebook, or its cells `only`, back to `cells`; `moved` are the cells that changed places since. */
export function restoreCells(
  session: Session,
  cells: readonly StoredCell[],
  only: readonly CellId[] | undefined,
  moved: ReadonlySet<CellId>,
  editor: Editor,
): Restored {
  const done: Restored = { changed: [], kept: [], masked: [] };
  const records = () => session.context.cells;
  const wanted = new Map(cells.map((cell) => [cell.id, cell]));
  const missing = only?.find((id) => !wanted.has(id) && records().get(id) === undefined);
  if (missing !== undefined) throw new CellNotFound({ cell: missing });
  const chosen = (id: CellId): boolean => only === undefined || only.includes(id);

  for (const id of [...records().order()]) {
    if (!chosen(id) || wanted.has(id)) continue;
    session.remove(id, editor);
    done.changed.push(id);
  }
  cells.forEach((cell, at) => {
    if (!chosen(cell.id)) return;
    const { id, type, source, title, manual } = cell;
    const now = records().get(id);
    if (now === undefined && cell.form === "large") {
      done.kept.push(id);
      return;
    }
    if (now === undefined) {
      const after = placeOf(cells, at, new Set(records().order()));
      session.add({ id, type, source, after }, editor);
      if (title !== undefined || manual)
        session.update(
          { cell: id, meta: { title: title ?? null, manual: manual ? true : null } },
          editor,
        );
      (cell.form === "whole" ? done.changed : done.masked).push(id);
      return;
    }
    if (only !== undefined && moved.has(id)) {
      session.move(id, placeOf(cells, at, new Set(records().order())), editor);
      done.changed.push(id);
    }
    const code = textHash(now.source) !== cell.stamp || now.type !== type;
    const named = now.meta.title !== title || (now.meta.manual === true) !== manual;
    if (!code && !named) return;
    if (code && cell.form !== "whole") {
      done.kept.push(id);
      return;
    }
    session.update(
      {
        cell: id,
        ...(code ? { source, type } : {}),
        ...(named ? { meta: { title: title ?? null, manual: manual ? true : null } } : {}),
      },
      editor,
    );
    if (!done.changed.includes(id)) done.changed.push(id);
  });
  if (only === undefined) reorder(session, cells, editor, done);
  return done;
}

/** The cells in the order of `cells`, each moved only when it is not there already. */
function reorder(
  session: Session,
  cells: readonly StoredCell[],
  editor: Editor,
  done: Restored,
): void {
  let after: CellId | null = null;
  for (const { id } of cells) {
    const order = session.context.cells.order();
    if (!order.includes(id)) continue;
    if ((order[order.indexOf(id) - 1] ?? null) !== after) {
      session.move(id, after, editor);
      if (!done.changed.includes(id)) done.changed.push(id);
    }
    after = id;
  }
}
