// The query engine a host injects into OutputView: query-json's JSONPath engine and its Filter chips compiler.
import type { QueryEngines } from "@jsnb/output-view/model";
import { chipsToJsonPath, createJsonPathEngine, jsonPathToChips } from "@jsnb/query-json";

/** Every engine output-view takes, and one call that frees it. */
export type HostEngines = Required<QueryEngines> & { readonly dispose: () => Promise<void> };

export function createHostEngines(): HostEngines {
  const jsonpath = createJsonPathEngine();
  return {
    jsonpath,
    chips: { toJsonPath: chipsToJsonPath, fromJsonPath: jsonPathToChips },
    dispose: async () => {
      await jsonpath.dispose();
    },
  };
}
