// Runs the query bar through the injected engines: loads an engine only when its mode is first used and
// turns every engine answer, rejection included, into the bar's result or error; nothing here throws.
import type { Path, QueryMode } from "@jsnb/core";

import type { Chip } from "./chips.js";
import type { EngineError, QueryEngines } from "./engines.js";
import { parsePath } from "./path.js";
import type { QueryFailure, QueryResult } from "./query.js";

export type RunOutcome =
  | { readonly ok: true; readonly value: QueryResult }
  | { readonly ok: false; readonly error: QueryFailure };

/** One run: the mode and its text (or Filter chips under `at`), the value, and the run's signal and timeout. */
export type QueryRun = {
  readonly mode: QueryMode;
  readonly text: string;
  readonly chips?: readonly Chip[];
  readonly at?: string;
  readonly json: unknown;
  readonly limit?: number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
};

const failure = (
  kind: string,
  message: string,
  position?: number,
): { ok: false; error: QueryFailure } => ({
  ok: false,
  error: position === undefined ? { kind, message } : { kind, message, position },
});

const unavailable = (mode: QueryMode): { ok: false; error: QueryFailure } =>
  failure(
    "unavailable",
    `The ${mode === "jsonpath" ? "JSONPath" : mode} engine is not available here.`,
  );

const fromEngine = (error: EngineError): { ok: false; error: QueryFailure } =>
  failure(error.kind ?? "runtime", error.message, error.position);

/** A rejection as a failure, keeping any `position` and `data.reason` it carries. */
export function rejected(cause: unknown): { ok: false; error: QueryFailure } {
  const message = cause instanceof Error ? cause.message : String(cause);
  const position: unknown =
    typeof cause === "object" && cause !== null ? Reflect.get(cause, "position") : undefined;
  const data: unknown =
    typeof cause === "object" && cause !== null ? Reflect.get(cause, "data") : undefined;
  const reason: unknown =
    typeof data === "object" && data !== null ? Reflect.get(data, "reason") : undefined;
  return failure(
    typeof reason === "string" ? reason : "runtime",
    message,
    typeof position === "number" ? position : undefined,
  );
}

/** Loads the engine behind a mode, the first time the user picks it. */
export async function loadMode(
  engines: QueryEngines,
  mode: QueryMode,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: QueryFailure }> {
  const engine = engines.jsonpath;
  if (engine === undefined || (mode === "filter" && engines.chips === undefined))
    return unavailable(mode);
  try {
    await engine.load();
    return { ok: true };
  } catch (cause) {
    return rejected(cause);
  }
}

const options = (run: QueryRun): { signal?: AbortSignal; timeoutMs?: number } => ({
  ...(run.signal === undefined ? {} : { signal: run.signal }),
  ...(run.timeoutMs === undefined ? {} : { timeoutMs: run.timeoutMs }),
});

/** Normalized paths from the engine as segments; one that does not parse is dropped (engines return valid ones). */
export const pathsOf = (normalized: readonly string[]): Path[] =>
  normalized.flatMap((text) => {
    const parsed = parsePath(text);
    return parsed.ok ? [parsed.value] : [];
  });

async function select(engines: QueryEngines, query: string, run: QueryRun): Promise<RunOutcome> {
  const compiled = engines.jsonpath?.compile(query);
  if (compiled === undefined) return unavailable(run.mode);
  if (!compiled.ok) return fromEngine(compiled.error);
  const answer = await compiled.value.select(run.json, options(run));
  return answer.ok
    ? { ok: true, value: { kind: "select", query, paths: pathsOf(answer.value.paths) } }
    : fromEngine(answer.error);
}

/** Runs one query; Filter compiles its chips to JSONPath with the host's compiler first and runs that. */
export async function runQuery(engines: QueryEngines, run: QueryRun): Promise<RunOutcome> {
  if (run.mode === "jsonpath") return select(engines, run.text, run);
  if (engines.chips === undefined) return unavailable(run.mode);
  return select(engines, engines.chips.toJsonPath(run.chips ?? [], run.at), run);
}
