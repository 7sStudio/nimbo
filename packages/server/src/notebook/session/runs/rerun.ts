// realm.rerunOnReload: a tab that attaches holding no client run (a reload, a takeover) gets the client cells the
// notebook's pages ran since the realm's last full reset run again, one at a time, in the order each first ran, so
// their DOM and listeners come back. A cell is run again only when its code is the code that ran and its last run
// ended well, or was cut by its page going; one that is not, or fails now, holds back the cells that depend on it.
// The runs are the tab's: once it goes, or an interrupt or a restart stops them, the rest are left as they are.
import type { CellId } from "@jsnb/core";
import { dependenciesOf } from "@jsnb/core";

import type { Rerun, SessionContext } from "../context.js";
import type { CellRecord } from "../records.js";
import { ranOther } from "../records.js";
import { createExecution } from "./executions.js";
import type { RunQueue } from "./queue.js";
import { queuedRun } from "./queue.js";

/** Whether the cell's last run is one to run again: it ran this code in a page this session and ended well, or ended
 * because its page went. */
function worthRunning(record: CellRecord | undefined): record is CellRecord {
  if (record?.type !== "client" || record.ran === undefined || ranOther(record)) return false;
  const last = record.last;
  if (last === undefined || last.restored === true || last.count === undefined) return false;
  return last.status === "ok" || (last.status === "interrupted" && last.error?.name === "PageGone");
}

/** Runs `rerun.cells` again one at a time while `going()` says so; settles once the last ended or the rest were left. */
export async function rerunClientCells(
  context: SessionContext,
  queue: RunQueue,
  rerun: Rerun,
  going: () => boolean,
): Promise<void> {
  const left = new Set<CellId>();
  for (const cell of rerun.cells) {
    if (!rerun.live() || !going() || !context.settings()["realm.rerunOnReload"]) return;
    const record = context.cells.get(cell);
    const held = dependenciesOf(context.cells.graph(), cell).some((each) => left.has(each));
    if (!worthRunning(record) || held) {
      left.add(cell);
      continue;
    }
    const execution = createExecution(context, cell, record.analysis.defines, {
      rerunFor: rerun.realmId,
    });
    const run = queuedRun(execution);
    queue.push(run);
    await run.done;
    if (execution.status !== "ok") left.add(cell);
  }
}
