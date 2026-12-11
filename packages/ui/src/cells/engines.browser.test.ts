// The page's query engine as main.ts builds it for the output viewers, in Chromium:
// query-json's JSONPath in its Web Worker and the Filter chips compiler.
import type { QueryEngines } from "@jsnb/output-view/model";
import { afterAll, describe, expect, it } from "vitest";

import { createPageEngines } from "./engines.js";

createPageEngines satisfies () => QueryEngines;

const engines = createPageEngines();
afterAll(async () => {
  await engines.jsonpath.dispose();
});

describe("the page's engines", () => {
  it("JSONPath selects in its worker", async () => {
    await engines.jsonpath.load();
    const compiled = engines.jsonpath.compile("$[?@.n > 1]");
    if (!compiled.ok) throw new Error(compiled.error.message);
    expect(await compiled.value.select([{ n: 1 }, { n: 2 }])).toEqual({
      ok: true,
      value: { paths: ["$[1]"] },
    });
  });

  it("compiles Filter chips to JSONPath and back", () => {
    const query = engines.chips.toJsonPath([{ key: "n", op: ">", value: 1 }]);
    expect(query).toBe("$[?@.n > 1]");
    expect(engines.chips.fromJsonPath(query)).toEqual({
      at: "$",
      chips: [{ key: "n", op: ">", value: 1 }],
    });
  });
});
