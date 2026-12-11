// output-view's query runs (model/run.ts: runQuery, loadMode) on the real engines in Node: JSONPath and
// Filter chips, with the failures exactly as those engines give them.
import { loadMode, runQuery } from "@jsnb/output-view/model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createNodeEngines } from "./engines.node.js";
import { failingEngineStub } from "./fixtures/failingEngineStub.js";

const engines = createNodeEngines();
beforeAll(async () => {
  await engines.jsonpath.load();
});
afterAll(() => engines.dispose());

const cancelled = (): AbortSignal => AbortSignal.abort();
const events = { data: [{ n: 1, ok: true }, { n: 2 }] };

describe("runQuery select", () => {
  it("runs JSONPath and reads the engine's normalized paths as segments", async () => {
    expect(
      await runQuery(engines, { mode: "jsonpath", text: "$.data[?@.n > 1]", json: events }),
    ).toEqual({
      ok: true,
      value: { kind: "select", query: "$.data[?@.n > 1]", paths: [["data", 1]] },
    });
  });

  it("compiles Filter chips with the host's compiler, under `at`, and runs that", async () => {
    const run = {
      mode: "filter",
      text: "",
      chips: [{ key: "ok", op: "exists" }],
      at: "$.data",
      json: events,
    } as const;
    expect(await runQuery(engines, run)).toEqual({
      ok: true,
      value: { kind: "select", query: "$.data[?@.ok]", paths: [["data", 0]] },
    });
  });
});

describe("runQuery select failures", () => {
  it("reports a syntax error with its position, a cancelled run and one past its time", async () => {
    const big = Array.from({ length: 200_000 }, (_, i) => ({ i }));
    const outcomes = await Promise.all([
      runQuery(engines, { mode: "jsonpath", text: "$[", json: {} }),
      runQuery(engines, { mode: "jsonpath", text: "$.a", json: { a: 1 }, signal: cancelled() }),
      runQuery(engines, { mode: "jsonpath", text: "$..*", json: big, timeoutMs: 1 }),
    ]);
    expect(outcomes).toMatchObject([
      { ok: false, error: { kind: "syntax", position: 2 } },
      { ok: false, error: { kind: "aborted" } },
      { ok: false, error: { kind: "timeout" } },
    ]);
  });
});

describe("loadMode", () => {
  it("loads the engine behind each mode", async () => {
    const loaded = await Promise.all([loadMode(engines, "filter"), loadMode(engines, "jsonpath")]);
    expect(loaded).toEqual([{ ok: true }, { ok: true }]);
  });

  it("refuses Filter with JSONPath but no chip compiler, and runs nothing", async () => {
    expect(await loadMode({ jsonpath: engines.jsonpath }, "filter")).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    const chipsOnly = { chips: engines.chips };
    const run = {
      mode: "filter",
      text: "",
      chips: [{ key: "a", op: "exists" }],
      json: {},
    } as const;
    expect(await runQuery(chipsOnly, run)).toMatchObject({
      ok: false,
      error: { message: "The filter engine is not available here." },
    });
  });
});

describe("a download that fails", () => {
  it("is the bar's error, not a crash", async () => {
    expect(await loadMode(failingEngineStub(new Error("network")), "jsonpath")).toEqual({
      ok: false,
      error: { kind: "runtime", message: "network" },
    });
  });
});
