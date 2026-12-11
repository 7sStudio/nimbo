// The query engines a host injects: structural types that query-json's engine and
// chip compiler satisfy as they are, so output-view never imports them.
import type { QueryMode } from "@jsnb/core";

import type { Chip } from "./chips.js";

/** An engine's failure: `kind` names it (syntax, timeout, unavailable…), `position` is the offset to underline. */
export type EngineError = {
  readonly kind?: string;
  readonly message: string;
  readonly position?: number;
};

/** The discriminated union every engine returns. */
export type EngineResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: EngineError };

export type RunOptions = { readonly signal?: AbortSignal; readonly timeoutMs?: number };

/** JSONPath (RFC 9535): results are normalized paths into the value (query-json's SelectEngine). */
export type SelectQueryEngine = {
  readonly id: string;
  readonly mode: "select";
  load(): Promise<void>;
  compile(query: string): EngineResult<{
    select(
      json: unknown,
      options?: RunOptions,
    ): Promise<EngineResult<{ readonly paths: readonly string[] }>>;
  }>;
};

/** Filter mode's compiler, query-json's chipsToJsonPath and jsonPathToChips. */
export type ChipCompiler = {
  toJsonPath(chips: readonly Chip[], at?: string): string;
  fromJsonPath(query: string): { readonly at: string; readonly chips: readonly Chip[] } | undefined;
};

/** `options.engines` / `:engines`: any may be absent; with none the Query button is hidden. */
export type QueryEngines = {
  readonly jsonpath?: SelectQueryEngine;
  readonly chips?: ChipCompiler;
};

/** The modes in the bar's order (Filter · JSONPath). */
export const queryModes: readonly QueryMode[] = ["filter", "jsonpath"];

const supports: Readonly<Record<QueryMode, (engines: QueryEngines) => boolean>> = {
  filter: (engines) => engines.jsonpath !== undefined && engines.chips !== undefined,
  jsonpath: (engines) => engines.jsonpath !== undefined,
};

/** The modes the injected engines allow: Filter needs JSONPath and the chip compiler, JSONPath its engine. */
export const availableModes = (engines: QueryEngines): readonly QueryMode[] =>
  queryModes.filter((mode) => supports[mode](engines));

/** The mode the bar opens in: Filter on a grid, JSONPath on a tree, else the first available; undefined
 * when no engine was injected (the Query button is then hidden). */
export function defaultMode(engines: QueryEngines, view: "tree" | "grid"): QueryMode | undefined {
  const modes = availableModes(engines);
  const preferred: QueryMode = view === "grid" ? "filter" : "jsonpath";
  return modes.includes(preferred) ? preferred : modes[0];
}
