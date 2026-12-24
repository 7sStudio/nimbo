// realm.execute: prepare the cell, evaluate the transform's output, run, settle.
import type { RealmExecute } from "@jsnb/core";
import { InvalidParams, RealmNotAttached } from "@jsnb/core";

import { isMountableDom, isReactElement, mountReactElement } from "../display/reactMount.js";
import { domSnapshot } from "../display/snapshot.js";
import type { Run } from "./run.js";
import { createRun } from "./run.js";
import { exposeView } from "./debugScope.js";
import type { RealmState } from "./state.js";
import { configureRedaction } from "./redact.js";
import { refusalOf } from "./unbound.js";
import { valueOutput } from "./value.js";

type Outcome =
  | { readonly ok: true; readonly value: unknown; readonly durationMs: number }
  | { readonly ok: false; readonly error: unknown; readonly durationMs: number };

type CellFunction = (scope: Record<string, unknown>) => unknown;

const isCellFunction = (value: unknown): value is CellFunction => typeof value === "function";

const notACell =
  "the compiled cell is not a function; realm.execute carries the transform's output";

/**
 * The indirect eval: the code is `(async (__scope) => { "use strict"; … })` and its
 * sourceURL, so evaluating it only creates the cell function. Anything else is a fault of the request, not of the cell,
 * so realm.execute fails as a call (InvalidParams, -32602) before the realm changes.
 */
function compile(code: string): CellFunction {
  const evaluate: (text: string) => unknown = globalThis.eval;
  let compiled: unknown;
  try {
    compiled = evaluate(code);
  } catch (cause) {
    throw new InvalidParams({ issues: [{ path: ["code"], message: notACell }] }, { cause });
  }
  if (isCellFunction(compiled)) return compiled;
  throw new InvalidParams({ issues: [{ path: ["code"], message: notACell }] });
}

/**
 * A stale run's outputs are dropped and an in-progress one is reported `interrupted` (a reset, or a re-run of a cell
 * still running); its pending stream text goes out first, and realm.execute stops waiting for it.
 */
export function retire(state: RealmState, run: Run, reportInterrupt: boolean): void {
  run.streams.flush();
  if (reportInterrupt && run.flags.inProgress && !run.flags.stale) {
    const durationMs = performance.now() - run.flags.startedAt;
    const report = { execution: run.execution, status: "interrupted" as const, durationMs };
    void state.reports.status({ ...report, defines: [...run.defines].sort() }); // queued; failures reach onError
  }
  run.flags.stale = true;
  run.abandon();
}

/** The previous run's disposers (a throw is an error output on the new execution), its container emptied; the run
 * applies the limits the daemon sent with it, or the realm's own. */
function prepare(state: RealmState, params: RealmExecute): Run {
  const previous = state.runs.get(params.cell);
  const { cell, execution } = params;
  const limits = params.limits ?? state.options.limits;
  const run = createRun(state.context, { cell, execution, limits });
  if (previous) {
    previous.disposers.run(run.reportError);
    retire(state, previous, true);
  }
  state.runs.set(params.cell, run);
  state.containers.empty(params.cell);
  run.install(params.bindings);
  return run;
}

async function evaluate(run: Run, fn: CellFunction): Promise<Outcome> {
  run.flags.startedAt = performance.now();
  const elapsed = (): number => performance.now() - run.flags.startedAt;
  try {
    const value = await Promise.race([fn(run.view), run.abandoned]);
    return { ok: true, value, durationMs: elapsed() };
  } catch (error) {
    return { ok: false, error, durationMs: elapsed() };
  } finally {
    run.flags.inProgress = false;
  }
}

/** Whether a returned value is shown in the cell's container: a React element or a detached DOM node is put there, and
 * what display drew (`display.chart(…)` as a last line) is there already. */
async function tryAutoMount(state: RealmState, run: Run, value: unknown): Promise<boolean> {
  if (value instanceof Node && state.containers.get(run.cell)?.contains(value) === true)
    return true;
  if (isReactElement(value)) {
    run.flags.usedContainer = true;
    const container = state.containers.ensure(run.cell);
    const slot = document.createElement("div");
    container.append(slot);
    await mountReactElement(
      value,
      slot,
      state.context.importModule,
      (cleanup) => {
        run.disposers.add(cleanup);
      },
      () => run.flags.stale,
    );
    return true;
  }
  if (isMountableDom(value)) {
    run.flags.usedContainer = true;
    state.containers.ensure(run.cell).append(value);
    return true;
  }
  return false;
}

const isStaleRun = (run: Run): boolean => run.flags.stale;

/** Pending stream text, the value, the container's DOM, then the status. */
async function settle(state: RealmState, run: Run, outcome: Outcome): Promise<void> {
  if (isStaleRun(run)) return;
  run.streams.flush();
  let finalOutcome = outcome;
  if (outcome.ok && outcome.value !== undefined) {
    try {
      const mounted = await tryAutoMount(state, run, outcome.value);
      if (!mounted) run.report(valueOutput(outcome.value, run.limits.maxValueBytes));
    } catch (error) {
      finalOutcome = { ok: false, error, durationMs: outcome.durationMs };
    }
  }
  await run.awaitRenders();
  if (isStaleRun(run)) return;
  const container = run.flags.usedContainer ? state.containers.get(run.cell) : undefined;
  if (container) run.report({ kind: "dom", ...domSnapshot(container) });
  await state.reports.status({
    execution: run.execution,
    status: finalOutcome.ok ? "ok" : "error",
    durationMs: finalOutcome.durationMs,
    defines: [...run.defines].sort(),
    ...(finalOutcome.ok ? {} : { error: state.context.errorInfo(finalOutcome.error) }),
  });
}

/**
 * Resolves `{}` once the run settled and its status report was answered; before attach it is RealmNotAttached. A name
 * the daemon could not bind and the page does not resolve ends the run in error before it starts: the cell's previous
 * run, its container and its timers stay as they were.
 */
export async function execute(
  state: RealmState,
  params: RealmExecute,
): Promise<Record<string, never>> {
  if (state.attachment.realmId === undefined) {
    throw new RealmNotAttached({ notebook: state.options.notebook });
  }
  const fn = compile(params.code);
  configureRedaction(params.secrets);
  if (params.env) state.env.replace(params.env);
  state.files.register(params.cell, params.map);
  const refusal = refusalOf(state.record, params.unbound);
  if (refusal !== undefined) {
    const { execution } = params;
    // no `defines`: the cell's previous run stays in effect in the page, and so do its names in the daemon's record
    await state.reports.status({ execution, status: "error", durationMs: 0, error: refusal });
    return {};
  }
  const run = prepare(state, params);
  exposeView(run.view);
  await settle(state, run, await evaluate(run, fn));
  return {};
}
