// The run commands: cell.run (its `source` applied first, stamped like an update), the last
// run's outputs, a value's slices and queries, the bindings of a cell, and notebook.run over a selection.
import type { CellId, Execution } from "@jsnb/core";
import {
  InvalidParams,
  cellBindings,
  cellCompare,
  cellOutputQuery,
  cellOutputs,
  cellOutputValue,
  cellRun,
  notebookClearOutputs,
  notebookRun,
} from "@jsnb/core";
import { formatCode } from "@jsnb/language";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";
import { followed } from "./cell.js";

type ValueAt = {
  readonly cell: CellId;
  readonly execution?: string | undefined;
  readonly index?: number | undefined;
};

const indexIssue = (message: string): InvalidParams =>
  new InvalidParams({ issues: [{ path: ["index"], message }] });

/**
 * The value output a slice or a query reads when `index` is left out: the last value output of the cell's last run
 * (an agent seldom knows the index); a run other than the last needs its index.
 */
function valueIndex(last: Execution | null, at: ValueAt): number {
  if (at.index !== undefined) return at.index;
  if (last === null) throw indexIssue(`${at.cell} has not run yet.`);
  if (at.execution !== undefined && at.execution !== last.id)
    throw indexIssue(
      `give the index of the value output in ${at.execution}, which is not the last run.`,
    );
  const index = last.outputs.findLastIndex((output) => output.kind === "value");
  if (index < 0) throw indexIssue(`the last run of ${at.cell} has no value output.`);
  return index;
}

export function runHandlers({ workspace, agent }: Services): readonly Bound[] {
  const session = (notebook: string) => workspace.notebooks.require(notebook);
  return [
    bind(cellRun, async ({ notebook, cell, source, base, ...waiting }, { declaration }) => {
      const open = await session(notebook);
      const notice = source === undefined ? undefined : open.diskNotice({ cell, source, base });
      if (source !== undefined)
        await followed({ agent }, open, cell, () => {
          open.update({ cell, source, base }, declaration);
        });
      const currentSettings = workspace.settings.current();
      if (currentSettings["editor.formatOnRun"]) {
        const record = open.cell(cell);
        if (record.type !== "markdown") {
          const pretty = formatCode(record.source, currentSettings["editor.tabSize"]);
          if (pretty !== record.source) open.update({ cell, source: pretty }, declaration);
        }
      }
      const ran = await open.runWithDependents(cell, { ...waiting, by: declaration });
      return notice === undefined ? ran : { ...ran, notice };
    }),
    bind(cellOutputs, async ({ notebook, cell }) => ({
      execution: (await session(notebook)).outputs(cell),
    })),
    bind(cellCompare, async ({ notebook, cell, limit }) =>
      (await session(notebook)).compare(cell, limit),
    ),
    bind(cellOutputValue, async ({ notebook, ...request }) => {
      const open = await session(notebook);
      const index = valueIndex(open.outputs(request.cell), request);
      return open.outputValue({ ...request, index });
    }),
    bind(cellBindings, async ({ notebook, cell }) => ({
      bindings: await (await session(notebook)).bindings(cell),
    })),
    bind(notebookRun, async ({ notebook, ...input }, { declaration }) =>
      (await session(notebook)).runAll({ ...input, by: declaration }),
    ),
    bind(notebookClearOutputs, async ({ notebook, cells }) => ({
      cleared: (await session(notebook)).clearOutputs(cells),
    })),
    bind(cellOutputQuery, async ({ notebook, ...request }) => {
      const open = await session(notebook);
      const index = valueIndex(open.outputs(request.cell), request);
      return open.outputQuery({ ...request, index });
    }),
  ];
}
