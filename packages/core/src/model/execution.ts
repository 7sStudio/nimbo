// Execution and ExecutionSummary: one run of a cell, in full and as the cell's last-run summary.
import { z } from "zod";

import { CellId, ExecutionId } from "./ids.js";
import { ErrorInfo, Output } from "./output.js";
import { Requester } from "./requester.js";

export const ExecStatus = z.enum(["idle", "queued", "running", "ok", "error", "interrupted"]);
export type ExecStatus = z.infer<typeof ExecStatus>;

/** A primitive parameter value passed into a notebook or cell run (`--param key=value`). */
export const RunParamValue = z.union([z.string(), z.number(), z.boolean()]);
export type RunParamValue = z.infer<typeof RunParamValue>;

/** Parameter values exposed to server cells as the frozen `params` built-in for a run. */
export const RunParams = z.record(z.string(), RunParamValue).readonly();
export type RunParams = z.infer<typeof RunParams>;

export const Execution = z
  .object({
    id: ExecutionId,
    cell: CellId,
    status: ExecStatus,
    startedAt: z.string(),
    /** The kernel session's execution count, as Jupyter's: the nth run to start since the kernel started; none for a
     * run that never started (a markdown cell's, one taken off the queue) or one read from the file. */
    count: z.number().int().positive().optional(),
    endedAt: z.string().optional(),
    durationMs: z.number().optional(),
    timedOut: z.boolean().optional(),
    outputs: z.array(Output).readonly(),
    error: ErrorInfo.optional(),
    /** A run notebook.run's stopOnError ended `interrupted` before it started: the cell whose run failed. */
    stoppedBy: CellId.optional(),
    /** Who asked for the run: the connection's declaration, as `meta.lastEdit` names an editor; an auto-run
     * dependent's is the one of the run that started it. Saved with the run. */
    requestedBy: Requester.optional(),
    /** Started by execution.autoRunDependents after that run of that cell ended well. */
    autoRun: z.object({ cell: CellId, execution: ExecutionId }).readonly().optional(),
    /** Read from the notebook file's saved outputs: a run of an earlier session, not this kernel's. */
    restored: z.literal(true).optional(),
  })
  .readonly();
export type Execution = z.infer<typeof Execution>;

/** Why execution.autoRunDependents left a dependent alone. */
export const AutoRunSkip = z.enum([
  "manual",
  "notRun",
  "cycle",
  "noPage",
  "upstream",
  "edited",
  "ran",
  "deleted",
  "stopped",
]);
export type AutoRunSkip = z.infer<typeof AutoRunSkip>;

/** The dependents a cell.run started automatically: their runs, those still waiting, and those left alone (`by`, the
 * cell whose failure or skip held an `upstream` one back). */
export const AutoRunReport = z
  .object({
    executions: z.array(Execution).readonly(),
    pending: z.array(CellId).readonly(),
    skipped: z
      .array(z.object({ cell: CellId, reason: AutoRunSkip, by: CellId.optional() }).readonly())
      .readonly(),
  })
  .readonly();
export type AutoRunReport = z.infer<typeof AutoRunReport>;

export const ExecutionSummary = z
  .object({
    id: ExecutionId,
    status: ExecStatus,
    startedAt: z.string(),
    count: z.number().int().positive().optional(),
    durationMs: z.number().optional(),
    hasError: z.boolean(),
    defines: z.array(z.string()).readonly(),
    requestedBy: Requester.optional(),
  })
  .readonly();
export type ExecutionSummary = z.infer<typeof ExecutionSummary>;
