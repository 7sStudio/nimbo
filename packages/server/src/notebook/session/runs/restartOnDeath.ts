// kernel.restartOnDeath: a kernel that died on its own is replaced at once, and the server cells that had run well in it
// run again in notebook order, ahead of the runs that were waiting, as one batch that stops at the first failure. The
// cell whose run the death cut is left, and so is every cell that depends on a server cell left, so a cell that kills
// the kernel is not run again by this. At most `maxRestarts` deaths a minute are answered; past that the kernel stays
// dead until a run or a restart.
import type { CellId } from "@jsnb/core";
import { dependenciesOf } from "@jsnb/core";

import type { SessionContext } from "../context.js";
import type { CellRecord } from "../records.js";
import { ranOther } from "../records.js";
import { createExecution } from "./executions.js";
import type { Batch, RunQueue } from "./queue.js";
import { queuedRun } from "./queue.js";

const maxRestarts = 3;
const windowMs = 60_000;

/** Whether the server cell's last run ended well in the kernel that went, with the code it has now. */
function ranWell(record: CellRecord): boolean {
  if (record.type !== "server" || record.status !== "ok" || ranOther(record)) return false;
  const last = record.last;
  return record.ran !== undefined && last?.status === "ok" && last.restored !== true;
}

/**
 * The server cells to run again in a new kernel, in notebook order: read before the dead kernel's runs are forgotten
 * (its cells go idle and their `ran` is cleared). `cut` is the cell whose run the death ended.
 */
export function serverCellsToRerun(context: SessionContext, cut: CellId | undefined): CellId[] {
  const graph = context.cells.graph();
  const servers = new Set(
    context.cells
      .list()
      .filter((record) => record.type === "server")
      .map((record) => record.id),
  );
  const well = new Set(
    context.cells
      .list()
      .filter((record) => record.id !== cut && ranWell(record))
      .map((record) => record.id),
  );
  return [...well].filter((cell) =>
    dependenciesOf(graph, cell).every((each) => !servers.has(each) || well.has(each)),
  );
}

/** The deaths answered lately, for the limit of `maxRestarts` a minute. */
export type DeathLog = number[];

/** Starts a new kernel for a dead one and queues `cells` to run again in it, when the setting asks for it. */
export function restartAfterDeath(
  context: SessionContext,
  queue: RunQueue,
  cells: readonly CellId[],
  deaths: DeathLog,
): void {
  if (!context.settings()["kernel.restartOnDeath"]) return;
  const now = context.now().getTime();
  while (deaths.length > 0 && now - (deaths[0] ?? now) >= windowMs) deaths.shift();
  if (deaths.length >= maxRestarts) {
    context.log.warn(
      { deaths: deaths.length },
      "the kernel died again within a minute: it is left dead until a run or a restart",
    );
    return;
  }
  deaths.push(now);
  context.log.info({ cells: cells.length }, "the kernel died: starting a new one");
  const waiting = queue.take();
  const batch: Batch = { stopped: false };
  for (const cell of cells) {
    const record = context.cells.get(cell);
    if (record === undefined) continue;
    queue.push(queuedRun(createExecution(context, cell, record.analysis.defines), batch));
  }
  for (const run of waiting) queue.push(run);
  if (cells.length === 0 && waiting.length === 0) {
    context.kernel.ready().catch((error: unknown) => {
      context.log.error({ err: error }, "the kernel that replaces a dead one did not start");
    });
  }
}
