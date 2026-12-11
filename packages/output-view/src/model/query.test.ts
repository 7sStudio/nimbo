// Tests query.ts: the query bar's reducer, its pin (meta.outputQuery) and its history.
import { describe, expect, it } from "vitest";

import type { QueryResult } from "./query.js";
import {
  fromPin,
  historySize,
  initialQuery,
  pinOf,
  queryText,
  reduceQuery,
  resultCount,
  resultLabel,
} from "./query.js";

const selected: QueryResult = { kind: "select", query: "$.a", paths: [["a"]] };
const done = reduceQuery(reduceQuery(initialQuery("jsonpath"), { type: "text", text: "$.a" }), {
  type: "succeeded",
  result: selected,
});

describe("reduceQuery editing", () => {
  it("starts closed and idle, with Only matches on", () => {
    expect(initialQuery("filter")).toMatchObject({
      mode: "filter",
      text: "",
      status: "idle",
      only: true,
      pinned: false,
    });
  });

  it("switches mode, clearing the text and the result; the same mode changes nothing", () => {
    const switched = reduceQuery(done, { type: "mode", mode: "filter" });
    expect(switched).toMatchObject({ mode: "filter", text: "", status: "idle", result: undefined });
    expect(reduceQuery(done, { type: "mode", mode: "jsonpath" })).toBe(done);
  });

  it("edits chips and the Only matches toggle", () => {
    const chips = [{ key: "a", op: "exists" as const }];
    expect(reduceQuery(initialQuery("filter"), { type: "chips", chips }).chips).toEqual(chips);
    expect(reduceQuery(done, { type: "only", only: false }).only).toBe(false);
  });

  it("goes back to the source on reset and keeps the query", () => {
    expect(reduceQuery({ ...done, pinned: true }, { type: "reset" })).toMatchObject({
      status: "idle",
      result: undefined,
      text: "$.a",
      pinned: false,
    });
  });
});

describe("reduceQuery running", () => {
  it("loads, runs and ends in a result or an error", () => {
    const loading = reduceQuery(initialQuery("jsonpath"), { type: "loading" });
    const loaded = reduceQuery(loading, { type: "loaded", mode: "jsonpath" });
    expect([loading.status, loaded.status, [...loaded.loaded]]).toEqual([
      "loading",
      "idle",
      ["jsonpath"],
    ]);
    expect(
      reduceQuery(reduceQuery(done, { type: "running" }), { type: "loaded", mode: "filter" })
        .status,
    ).toBe("running");
    expect(reduceQuery(done, { type: "running" })).toMatchObject({
      status: "running",
      error: undefined,
    });
    expect(
      reduceQuery(
        { ...done, pinned: true },
        { type: "failed", error: { kind: "syntax", message: "x", position: 1 } },
      ),
    ).toMatchObject({
      status: "failed",
      result: undefined,
      error: { kind: "syntax", message: "x", position: 1 },
      pinned: false,
    });
  });
});

describe("reduceQuery history", () => {
  it("remembers each successful query once per mode, newest first, up to the history size", () => {
    let state = done;
    for (let i = 0; i < historySize + 5; i += 1)
      state = reduceQuery(reduceQuery(state, { type: "text", text: `$[${String(i % 60)}]` }), {
        type: "succeeded",
        result: selected,
      });
    state = reduceQuery(reduceQuery(state, { type: "text", text: "$[3]" }), {
      type: "succeeded",
      result: selected,
    });
    expect(state.history.jsonpath?.length).toBe(historySize);
    expect(state.history.jsonpath?.slice(0, 2)).toEqual(["$[3]", "$[54]"]);
  });
});

describe("pins", () => {
  it("pins a result, never a query that has not run", () => {
    expect(pinOf(reduceQuery(done, { type: "pin" }))).toEqual({ mode: "jsonpath", query: "$.a" });
    expect(pinOf(reduceQuery(initialQuery("filter"), { type: "pin" }))).toBeUndefined();
    expect(reduceQuery(reduceQuery(done, { type: "pin" }), { type: "unpin" }).pinned).toBe(false);
  });

  it("stores Filter mode as its Filter text and restores the chips", () => {
    const filter = reduceQuery(initialQuery("filter"), {
      type: "chips",
      chips: [{ key: "status", op: "=", value: "succeeded" }],
    });
    expect(queryText(filter)).toBe("status = succeeded");
    expect(fromPin({ mode: "filter", query: "status = succeeded" })).toMatchObject({
      mode: "filter",
      chips: [{ key: "status", op: "=", value: "succeeded" }],
      pinned: true,
    });
    expect(fromPin({ mode: "filter", query: "no operator" })).toMatchObject({
      chips: [],
      pinned: false,
    });
    expect(fromPin({ mode: "jsonpath", query: "$.a" })).toMatchObject({
      mode: "jsonpath",
      text: "$.a",
      pinned: true,
    });
  });
});

describe("resultLabel", () => {
  it("counts selected nodes", () => {
    expect([resultLabel(selected), resultCount(selected)]).toEqual(["1 node", "1 node"]);
  });
});
