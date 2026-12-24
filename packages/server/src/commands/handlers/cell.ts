// The cell edits: add (with `run`, run and wait as cell.run does), get, update, revert, mark reviewed,
// move and delete, each stamped with the connection's declaration in `meta.lastEdit`.
import {
  cellAdd,
  cellDelete,
  cellFormat,
  cellGet,
  cellMarkReviewed,
  cellMove,
  cellPatch,
  cellRevert,
  cellReviewChange,
  cellUpdate,
  InvalidParams,
  textHash,
} from "@jsnb/core";
import { formatCode } from "@jsnb/language";

import type { CellId } from "@jsnb/core";
import type { Session } from "../../notebook/session/session.js";
import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

/** Applies an edit of `cell`; the turn that made a change follows it when the user undoes one and takes that back. */
export async function followed(
  { agent }: Pick<Services, "agent">,
  open: Session,
  cell: CellId,
  edit: () => void,
): Promise<void> {
  const was = open.cell(cell).source;
  edit();
  const now = open.cell(cell);
  if (now.source !== was && open.isRecalled(cell))
    await agent.changeFollowed(open.ref, { was, cell: now });
}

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

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length) {
    const found = haystack.indexOf(needle, pos);
    if (found === -1) break;
    count += 1;
    pos = found + needle.length;
  }
  return count;
}

function applyPatchEdits(
  source: string,
  edits: readonly {
    readonly oldText: string;
    readonly newText: string;
    readonly replaceAll: boolean;
  }[],
): string {
  let next = source;
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    if (edit === undefined) continue;
    const { oldText, newText, replaceAll } = edit;
    const count = countOccurrences(next, oldText);
    if (count === 0) {
      throw new InvalidParams({
        issues: [
          {
            path: ["edits", i, "oldText"],
            message: `Edit ${String(i)} found 0 matches for oldText.`,
          },
        ],
      });
    }
    if (!replaceAll && count > 1) {
      throw new InvalidParams({
        issues: [
          {
            path: ["edits", i, "oldText"],
            message: `Edit ${String(i)} found ${String(count)} matches for oldText; expected exactly 1 (provide more context or set replaceAll: true).`,
          },
        ],
      });
    }
    // Use a function replacement on single replace so `$&` / `$$` in code are never interpreted.
    next = replaceAll ? next.split(oldText).join(newText) : next.replace(oldText, () => newText);
  }
  return next;
}

export function cellHandlers({ workspace, agent }: Services): readonly Bound[] {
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
    bind(cellUpdate, async ({ notebook, ...input }, { declaration }) => {
      const open = await session(notebook);
      let result: ReturnType<typeof updated> | undefined;
      await followed({ agent }, open, input.cell, () => {
        result = updated(open, input, declaration);
      });
      return result ?? { cell: open.cell(input.cell) };
    }),
    bind(cellPatch, async ({ notebook, cell, base, edits }, { declaration }) => {
      const open = await session(notebook);
      const current = open.cell(cell);
      const next = applyPatchEdits(current.source, edits);
      const result = updated(open, { cell, source: next, base }, declaration);
      return { ...result, textHash: textHash(result.cell.source) };
    }),
    bind(cellRevert, async ({ notebook, cell }, { declaration }) => {
      const open = await session(notebook);
      const revert = () => open.revert(cell, declaration);
      return { cell: workspace.history.grouped(open, { kind: "undo" }, revert) };
    }),
    bind(cellReviewChange, async ({ notebook, ...input }, { declaration }) => {
      const open = await session(notebook);
      const was = open.cell(input.cell).source;
      const review = () => open.reviewChange(input, declaration);
      const cell =
        input.decision === "undo"
          ? workspace.history.grouped(open, { kind: "undo" }, review)
          : review();
      if (cell.source !== was) await agent.changeFollowed(open.ref, { was, cell });
      return { cell };
    }),
    bind(cellMarkReviewed, async ({ notebook, cell }) => ({
      cell: (await session(notebook)).markReviewed(cell),
    })),
    bind(cellMove, async ({ notebook, cell, after }, { declaration }) => ({
      order: [...(await session(notebook)).move(cell, after, declaration)],
    })),
    bind(cellDelete, async ({ notebook, cell }, { declaration }) => {
      (await session(notebook)).remove(cell, declaration);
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
