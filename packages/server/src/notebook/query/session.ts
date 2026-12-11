// cell.outputQuery on a session: the full value of the queried run's `value` output (the cell's last run,
// or `execution` when it names it), then the daemon's JSON engine, where a retained value is held under its key
// (sent to its worker once). The answer carries the mode and how long the whole query took.
import type { Chip, QueryMode } from "@jsnb/core";

import { timerMs } from "../../kernel/timers.js";
import type { SessionContext } from "../session/context.js";
import { fullValueOf, queriedRun } from "../session/runs/outputs.js";
import type { JsonEngines } from "./engines.js";
import { heldKey } from "./engines.js";
import type { QueryAnswer } from "./outputQuery.js";
import { jsonQuery } from "./outputQuery.js";

export type OutputQueryRequest = {
  readonly cell: string;
  readonly execution?: string | undefined;
  readonly index: number;
  readonly mode: QueryMode;
  readonly query: string | readonly Chip[];
  readonly at?: string | undefined;
  readonly limit: number;
};

export type OutputQueryAnswer = QueryAnswer & {
  readonly mode: QueryMode;
  readonly durationMs: number;
};

export type QueryParts = { readonly engines: JsonEngines };

/** cell.outputQuery. */
export async function outputQuery(
  context: SessionContext,
  parts: QueryParts,
  request: OutputQueryRequest,
): Promise<OutputQueryAnswer> {
  const started = performance.now();
  await context.runs.retained.settled(); // the budget applied to every value kept before this query
  const run = queriedRun(context, request.cell, request.execution);
  const root = fullValueOf(context, run, request.index);
  const retained = context.runs.retained.get(run.id, request.index) !== undefined;
  const settings = context.settings();
  const answer = await jsonQuery(parts.engines, {
    mode: request.mode,
    query: request.query,
    at: request.at,
    root,
    limit: request.limit,
    key: retained ? heldKey(context.holdKey, run.id, request.index) : undefined,
    timeoutMs: timerMs(settings["query.timeoutMs"]),
    maxBytes: settings["outputs.maxValueBytes"],
  });
  return { mode: request.mode, ...answer, durationMs: Math.round(performance.now() - started) };
}
