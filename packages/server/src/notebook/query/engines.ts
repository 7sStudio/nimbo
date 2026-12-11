// The JSON query engine of cell.outputQuery: JSONPath (Filter mode's too), one for the whole daemon,
// created and loaded on first use, its worker stopped when the daemon stops. The timeout is passed per query,
// so a change of query.timeoutMs applies at once. A retained value is held in the engine's worker under its key
// (heldKey): sent there with its first query only, within outputs.retainMaxBytes (read at each send), the oldest
// let go first; released when the daemon lets the value go.
import type { Settings } from "@jsnb/core";
import type { HoldingSelectEngine } from "@jsnb/query-json";
import { createJsonPathEngine } from "@jsnb/query-json";

import { OutputQueryFailed } from "./errors.js";

export type JsonEngines = {
  readonly jsonpath: () => Promise<HoldingSelectEngine>;
  /** Lets the value held under `key` go, if the engine was started. */
  readonly release: (key: string) => void;
  readonly dispose: () => Promise<void>;
};

/** The key a retained value is held under in the engine: its notebook, its run and its output's index. */
export const heldKey = (ref: string, execution: string, index: number): string =>
  `${ref}#${execution}:${String(index)}`;

/** `load()` never rejects: a failure surfaces as an `unavailable` error from compile (query-json's contract). */
const loaded = async (engine: HoldingSelectEngine): Promise<HoldingSelectEngine> => {
  await engine.load();
  return engine;
};

/** Refuses a query that comes after the daemon stopped its engine: no worker starts again. */
const stopped = (): Promise<never> =>
  Promise.reject(
    new OutputQueryFailed({ mode: "jsonpath", reason: "closed" }, "the daemon is stopping."),
  );

export function createJsonEngines(settings: () => Settings): JsonEngines {
  const options = { heldMaxBytes: () => settings()["outputs.retainMaxBytes"] };
  let jsonpath: HoldingSelectEngine | undefined;
  let disposed = false;
  return {
    jsonpath: () => (disposed ? stopped() : loaded((jsonpath ??= createJsonPathEngine(options)))),
    release: (key) => {
      jsonpath?.release(key);
    },
    dispose: async () => {
      disposed = true;
      await jsonpath?.dispose();
    },
  };
}
