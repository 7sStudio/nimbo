// Tests rawJson.ts: bounded iterative pretty-printing, parity with toJSON, deep nesting safety, and UTF-16 safe slicing.
import { describe, expect, it } from "vitest";

import { toJSON } from "./export.js";
import { sliceUtf16, toBoundedJSON } from "./rawJson.js";

describe("sliceUtf16", () => {
  it("never splits a UTF-16 surrogate pair at the cut boundary", () => {
    const text = "ab😀cd"; // indices: a=0, b=1, high=2, low=3, c=4, d=5
    expect(sliceUtf16(text, 3)).toBe("ab");
    expect(sliceUtf16(text, 4)).toBe("ab😀");
    expect(sliceUtf16(text, 6)).toBe(text);
    expect(sliceUtf16(text, 0)).toBe("");
  });
});

describe("toBoundedJSON", () => {
  it("matches toJSON byte-for-byte when the value fits within the limit", () => {
    const cases: unknown[] = [
      null,
      true,
      42,
      "hello",
      { $type: "undefined" },
      {
        a: [1, true, null, "x"],
        omitted: { $type: "undefined" },
        fn: { $type: "function", name: "f" },
      },
      { allOmitted: { x: { $type: "undefined" } }, emptyArr: [], emptyObj: {} },
      {
        d: { $type: "date", iso: "2026-10-10T14:02:11.000Z" },
        b: { $type: "bigint", value: "99" },
        re: { $type: "regexp", source: "^a", flags: "g" },
        err: { $type: "error", name: "TypeError", message: "bad" },
        bytes: { $type: "bytes", length: 2, base64: "aGk=" },
        cut: { $type: "truncated" },
        negZero: { $type: "number", value: "-0" },
        nan: { $type: "number", value: "NaN" },
      },
      {
        $type: "map",
        entries: [
          ["a", 1],
          [2, "two"],
          ["drop", { $type: "undefined" }],
        ],
      },
      {
        $type: "map",
        entries: [[{ k: 1 }, "v"]],
      },
      { $type: "set", values: [1, { $type: "undefined" }] },
      { a: { id: 1 }, ref: { $type: "ref", path: ["a"] }, self: { $type: "ref", path: [] } },
    ];
    for (const value of cases) {
      expect(toBoundedJSON(value)).toEqual({ text: toJSON(value), truncated: false });
    }
  });

  it("stops promptly at the character limit without splitting surrogate pairs", () => {
    const big = Array.from({ length: 50_000 }, (_, i) => ({ id: i, icon: "😀" }));
    const res = toBoundedJSON(big, big, 200);
    expect(res.truncated).toBe(true);
    expect(res.text.length).toBeLessThanOrEqual(200);
    // No lone high surrogate at end
    const last = res.text.charCodeAt(res.text.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });

  it("handles 5,000-level deep nesting without overflowing the call stack", () => {
    let deep: unknown = { leaf: 1 };
    for (let i = 0; i < 5000; i += 1) deep = { next: deep };
    const res = toBoundedJSON(deep, deep, 4096);
    expect(res.truncated).toBe(true);
    expect(res.text.startsWith('{\n  "next": {')).toBe(true);
  });
});
