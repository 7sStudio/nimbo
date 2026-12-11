// The engine contract: query-json's real engines satisfy output-view's injected engine types,
// checked by the compiler with `satisfies`, and each answers a query through the viewer's interface in Node.
import type {
  ChipCompiler,
  SelectQueryEngine,
  TransformQueryEngine,
} from "@jsnb/output-view/model";
import {
  chipsToJsonPath,
  createJsExprEngine,
  createJsonPathEngine,
  jsonPathToChips,
} from "@jsnb/query-json";
import { afterAll, describe, expect, it } from "vitest";

import { createNodeEngines } from "./engines.node.js";

// Type-level: each real engine, as its package creates it, is the interface output-view declares for it.
createJsonPathEngine satisfies () => SelectQueryEngine;
createJsExprEngine satisfies () => TransformQueryEngine;
({ toJsonPath: chipsToJsonPath, fromJsonPath: jsonPathToChips }) satisfies ChipCompiler;

const engines = createNodeEngines();
afterAll(() => engines.dispose());

describe("the real engines through output-view's interface", () => {
  it("JSONPath selects normalized paths", async () => {
    await engines.jsonpath.load();
    const compiled = engines.jsonpath.compile("$[?@.n > 1]");
    if (!compiled.ok) throw new Error(compiled.error.message);
    expect(await compiled.value.select([{ n: 1 }, { n: 2 }])).toEqual({
      ok: true,
      value: { paths: ["$[1]"] },
    });
  });

  it("JS expression engine transforms a value", async () => {
    const js = createJsExprEngine();
    await js.load();
    const compiled = js.compile("$.map(x => x.n)");
    if (!compiled.ok) throw new Error(compiled.error.message);
    expect(await compiled.value.transform([{ n: 1 }, { n: 2 }])).toEqual({
      ok: true,
      value: { value: [1, 2], count: 2 },
    });
  });

  it("chips compile to JSONPath and read back", () => {
    const query = engines.chips.toJsonPath([{ key: "n", op: ">", value: 1 }]);
    expect(query).toBe("$[?@.n > 1]");
    expect(engines.chips.fromJsonPath(query)).toEqual({
      at: "$",
      chips: [{ key: "n", op: ">", value: 1 }],
    });
  });
});
