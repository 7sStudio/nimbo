// Tests diffSummary.ts: what a changed cell's chip says about the size of its edit.
import { describe, expect, it } from "vitest";

import { diffLineSummary } from "./diffSummary.js";

describe("diffLineSummary", () => {
  it("counts added and removed lines, a changed line as both", () => {
    expect(diffLineSummary("a\nb", "a\nb")).toBe("");
    expect(diffLineSummary("", "a\nb")).toBe("+2");
    expect(diffLineSummary("a\nb\nc", "a\nc")).toBe("-1");
    expect(diffLineSummary("a\nb\nc", "a\nx\nc\nd")).toBe("+2/-1");
  });

  it("still counts in a cell too long to compare line by line", () => {
    const long = Array.from({ length: 400 }, (_, i) => `line ${String(i)}`).join("\n");
    expect(diffLineSummary(long, `${long}\nmore`)).toBe("+1");
  });
});
