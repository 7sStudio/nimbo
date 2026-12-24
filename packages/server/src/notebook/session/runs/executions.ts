// One run's record (an Execution) through the run's life: created queued (the cell's previous
// run's retained values dropped), every status transition a cell.status event, every output a cell.output event and,
// for a value, its full form retained; the terminal status with its duration and error. The cell's events follow its
// latest run: an earlier run of a cell run again goes on and answers its own waiter, without events.
import type { CellId, ErrorInfo, ExecStatus, ExecutionId, FullValue, Output } from "@jsnb/core";

import type { SessionContext } from "../context.js";
import type { ExecutionRecord } from "../records.js";
import { terminalStatuses } from "../records.js";
import { isPlainTextNotebook } from "@jsnb/core";

import { savesOutputs } from "../fileForm.js";

/** Maximum outputs recorded per execution to prevent runaway loops/timers from exhausting daemon memory. */
export const maxExecutionOutputs = 5_000;
const truncatedExecutions = new WeakSet<ExecutionRecord>();

/** An execution id no cell of the notebook uses (from the injected generator). */
function freshId(context: SessionContext): ExecutionId {
  const used = new Set(
    context.cells.list().flatMap((record) => (record.last ? [record.last.id] : [])),
  );
  let id = context.ids.execution();
  while (used.has(id)) id = context.ids.execution();
  return id;
}

/** The cell's run of `execution`, when it is still the cell's latest (events of older runs are dropped). */
const isLatest = (context: SessionContext, execution: ExecutionRecord): boolean =>
  context.cells.get(execution.cell)?.last === execution;

/** A queued run of `cell`: the cell's latest from now on. */
export function createExecution(
  context: SessionContext,
  cell: CellId,
  defines: readonly string[],
  by: {
    readonly requestedBy?: ExecutionRecord["requestedBy"];
    readonly autoRun?: ExecutionRecord["autoRun"];
    readonly rerunFor?: string;
  } = {},
): ExecutionRecord {
  const { requestedBy, autoRun, rerunFor } = by;
  const record = context.cells.require(cell);
  if (record.last) context.runs.retained.drop(record.last.id);
  if (record.last && terminalStatuses.has(record.last.status)) record.previous = record.last;
  const execution: ExecutionRecord = {
    id: freshId(context),
    cell,
    status: "queued",
    startedAt: context.now().toISOString(),
    outputs: [],
    defines,
    ...(requestedBy === undefined ? {} : { requestedBy }),
    ...(autoRun === undefined ? {} : { autoRun }),
    ...(rerunFor === undefined ? {} : { rerunFor }),
  };
  record.last = execution;
  record.status = "queued";
  context.emit("cell.status", { cell, execution: execution.id, status: "queued" });
  return execution;
}

/** A status transition; the cell follows its latest run. */
export function setStatus(
  context: SessionContext,
  execution: ExecutionRecord,
  status: ExecStatus,
): void {
  execution.status = status;
  if (status === "running" && execution.count === undefined)
    execution.count = context.runs.executions += 1;
  if (!isLatest(context, execution)) return;
  const record = context.cells.require(execution.cell);
  record.status = status;
  const { count } = execution;
  context.emit("cell.status", {
    cell: execution.cell,
    execution: execution.id,
    status,
    ...(count === undefined ? {} : { count }),
  });
}

export type Ending = {
  readonly status: ExecStatus;
  readonly durationMs: number;
  readonly error?: ErrorInfo;
};

/** The terminal status of a run with its duration and, for an error, its ErrorInfo. */
export function finish(context: SessionContext, execution: ExecutionRecord, ending: Ending): void {
  execution.endedAt = context.now().toISOString();
  execution.durationMs = ending.durationMs;
  execution.ownOutputs = execution.outputs.length;
  if (ending.error) execution.error = ending.error;
  setStatus(context, execution, ending.status);
  if (isPlainTextNotebook(context.ref)) {
    if (isLatest(context, execution)) context.kept.ask();
    return;
  }
  // a finished run is a change of the file when the file keeps outputs, or holds some the policy now leaves out
  const outputsInFile = savesOutputs(context.settings(), context.header) || context.header.outputs;
  if (isLatest(context, execution) && outputsInFile && !repeated(context, execution))
    context.autosave.touched();
}

/** The outputs a run made itself, without those that joined it after it ended. */
const ownOf = (execution: ExecutionRecord): readonly Output[] =>
  execution.outputs.slice(0, execution.ownOutputs ?? execution.outputs.length);

/** A run again for a tab that loaded afresh that ended as the run before it did, with the same outputs of its own: the
 * file has nothing new to keep. */
function repeated(context: SessionContext, execution: ExecutionRecord): boolean {
  const before = context.cells.get(execution.cell)?.previous;
  if (execution.rerunFor === undefined || before === undefined) return false;
  if (before.status !== execution.status) return false;
  return JSON.stringify(ownOf(before)) === JSON.stringify(ownOf(execution));
}

/**
 * One output: kept on its run (a waiter gets it), and for the cell's latest run streamed as cell.output with a value's
 * full form (or its own json) retained when allowed.
 */
export function addOutput(
  context: SessionContext,
  execution: ExecutionRecord,
  arrived: Output,
  full?: FullValue,
): void {
  if (execution.outputs.length >= maxExecutionOutputs) {
    if (!truncatedExecutions.has(execution)) {
      truncatedExecutions.add(execution);
      const notice: Output = {
        kind: "stream",
        stream: "stderr",
        text: `\n[nimbo] output limit reached (${String(maxExecutionOutputs)} items); further outputs for this run are truncated.\n`,
      };
      execution.outputs.push(notice);
      if (isLatest(context, execution)) {
        context.emit("cell.output", {
          cell: execution.cell,
          execution: execution.id,
          output: notice,
        });
      }
    }
    return;
  }
  const index = execution.outputs.length;
  // an error output comes from a callback: raised while its run went on, or once it had ended
  const output: Output =
    arrived.kind === "error"
      ? { ...arrived, when: terminalStatuses.has(execution.status) ? "after" : "during" }
      : arrived;
  execution.outputs.push(output);
  if (!isLatest(context, execution)) return;
  context.emit("cell.output", { cell: execution.cell, execution: execution.id, output });
  if (output.kind !== "value" || !context.settings()["outputs.retainFullValue"]) return;
  // a value is kept only when it is whole: the full form unless the kernel cut it at its budget (`full.truncated`:
  // never retained, larger than the budget), else the output's own json unless that is cut too
  const { retained } = context.runs;
  if (full?.truncated) {
    retained.refuse(execution.id, index, {
      why: "tooLarge",
      budget: context.runs.kernelBudget,
      byKernel: true,
    });
  } else if (full) retained.keep(execution.id, index, full.json);
  else if (output.truncated) retained.refuse(execution.id, index, { why: "noFullForm" });
  else retained.keep(execution.id, index, output.json);
}

/** The latest run of some cell with id `execution`, if any cell still has it. */
export function findExecution(
  context: SessionContext,
  execution: ExecutionId,
): ExecutionRecord | undefined {
  return context.cells.list().find((record) => record.last?.id === execution)?.last;
}
