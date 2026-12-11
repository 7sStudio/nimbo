// The output viewers' query engine, built once at start: query-json's JSONPath engine and its Filter chips compiler.
import { chipsToJsonPath, createJsonPathEngine, jsonPathToChips } from "@jsnb/query-json";

/** The engines output-view takes (its QueryEngines). */
export function createPageEngines() {
  return {
    jsonpath: createJsonPathEngine(),
    chips: { toJsonPath: chipsToJsonPath, fromJsonPath: jsonPathToChips },
  };
}
