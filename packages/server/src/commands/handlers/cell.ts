// The cell edits: add (with `run`, run and wait as cell.run does), get, update, revert, mark reviewed,
// move and delete, each stamped with the connection's declaration in `meta.lastEdit`.
import {
  cellAdd,
  cellDelete,
  cellFormat,
  cellGet,
  cellMarkReviewed,
  cellMove,
  cellRevert,
  cellUpdate,
  textHash,
} from "@jsnb/core";
import { formatCode } from "@jsnb/language";

import type { Session } from "../../notebook/session/session.js";
import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

/** cell.update's answer: the cell, and a notice for an edit sent without base over the file's source. */
function updated(
  open: Session,
  input: Parameters<Session["update"]>[0],
  declaration: Parameters<Session["update"]>[1],
) {
  const notice = open.diskNotice(input);
  const cell = open.update(input, declaration);
  return { cell, ...(notice === undefined ? {} : { notice }) };
}

export function cellHandlers({ workspace }: Services): readonly Bound[] {
  const session = (notebook: string) => workspace.notebooks.require(notebook);
  return [
    bind(cellAdd, async ({ notebook, type, source, after, id, run }, { declaration }) => {
      const open = await session(notebook);
      // A client cell that cannot run is refused before it is added, so the call fails without a change.
      if (run && type === "client") await open.realmReady();
      const cell = open.add({ type, source, after, id }, declaration);
      if (!run) return { cell };
      const execution = await open.run(cell.id, {
        wait: true,
        timeoutMs: 30_000,
        by: declaration,
      });
      return { cell: open.cell(cell.id), execution };
    }),
    bind(cellGet, async ({ notebook, cell }) => {
      const found = (await session(notebook)).cell(cell);
      return { cell: found, textHash: textHash(found.source) };
    }),
    bind(cellUpdate, async ({ notebook, ...input }, { declaration }) =>
      updated(await session(notebook), input, declaration),
    ),
    bind(cellRevert, async ({ notebook, cell }, { declaration }) => ({
      cell: (await session(notebook)).revert(cell, declaration),
    })),
    bind(cellMarkReviewed, async ({ notebook, cell }) => ({
      cell: (await session(notebook)).markReviewed(cell),
    })),
    bind(cellMove, async ({ notebook, cell, after }) => ({
      order: [...(await session(notebook)).move(cell, after)],
    })),
    bind(cellDelete, async ({ notebook, cell }) => {
      (await session(notebook)).remove(cell);
      return {};
    }),
    bind(cellFormat, async ({ notebook, cell }, { declaration }) => {
      const open = await session(notebook);
      const tabSize = workspace.settings.current()["editor.tabSize"];
      const targets = cell === undefined ? open.state().cells : [open.cell(cell)];
      const formatted = [];
      for (const target of targets) {
        if (target.type === "markdown") continue;
        const next = formatCode(target.source, tabSize);
        if (next !== target.source) {
          open.update({ cell: target.id, source: next }, declaration);
          formatted.push(target.id);
        }
      }
      return { formatted };
    }),
  ];
}
