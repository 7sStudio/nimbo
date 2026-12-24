// The local history commands over the workspace's history (notebook/history/service.ts).
import {
  historyClear,
  historyDeletedCells,
  historyDeletedNotebooks,
  historyDiff,
  historyForgetNotebook,
  historyList,
  historyRestore,
  historyRestoreNotebook,
} from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { CallContext } from "../context.js";
import type { Services } from "../services.js";

/** Whether a version read is one the caller will name later; the page follows them instead. */
const settled = ({ declaration }: CallContext): boolean => declaration.client !== "ui";

export function historyHandlers({ workspace }: Services): readonly Bound[] {
  const { history, notebooks } = workspace;
  return [
    bind(historyList, (input, call) => history.list({ ...input, settled: settled(call) })),
    bind(historyDiff, (input, call) => history.diff({ ...input, settled: settled(call) })),
    bind(historyRestore, async ({ notebook, version, cells }, { declaration }) =>
      history.restore(await notebooks.require(notebook), { version, cells }, declaration),
    ),
    bind(historyDeletedCells, async ({ notebook, limit }, call) => ({
      cells: await history.deletedCells(notebook, limit, settled(call)),
    })),
    bind(historyDeletedNotebooks, () => ({ notebooks: history.deletedNotebooks() })),
    bind(historyRestoreNotebook, async ({ id, to }) => {
      const returned = await history.returnNotebook(id, to);
      await notebooks.listChanged();
      return returned;
    }),
    bind(historyClear, async ({ notebook }) => {
      await history.clear(notebook);
      return {};
    }),
    bind(historyForgetNotebook, ({ id }) => {
      history.forget(id);
      return {};
    }),
  ];
}
