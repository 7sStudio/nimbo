// Tests review.ts: the changes of a review, and that deciding them one by one, in any order and either way, ends with
// the code each decision asked for.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { changeAt, decideChange, reviewChanges } from "./review.js";

const text = (...lines: string[]): string => lines.join("\n");

describe("reviewChanges", () => {
  it("separates replaced, added and removed lines, each named by a line of the code now", () => {
    expect(reviewChanges(text("a", "b", "c", "d", "e"), text("a", "B", "c", "e", "f"))).toEqual([
      { line: 2, removed: ["b"], added: ["B"] },
      { line: 4, removed: ["d"], added: [] },
      { line: 5, removed: [], added: ["f"] },
    ]);
    expect(reviewChanges("same", "same")).toEqual([]);
  });

  it("names lines removed on both sides of the only line left apart", () => {
    const changes = reviewChanges(text("x", "a", "y"), "a");
    expect(changes.map((change) => change.line)).toEqual([1, 2]);
    expect(changeAt(changes, 2)?.removed).toEqual(["y"]);
  });
});

describe("decideChange", () => {
  const review = {
    previousSource: text("a", "b", "c", "d"),
    source: text("a", "B", "c", "D", "E"),
  };

  it("keeps one change and leaves the other to review", () => {
    const kept = decideChange(review, 2, "keep");
    expect(kept).toEqual({ previousSource: text("a", "B", "c", "d"), source: review.source });
    expect(reviewChanges(kept?.previousSource ?? "", review.source)).toHaveLength(1);
  });

  it("undoes one change, by any of its lines, and leaves the other in the code", () => {
    expect(decideChange(review, 5, "undo")).toEqual({
      previousSource: review.previousSource,
      source: text("a", "B", "c", "d"),
    });
    expect(decideChange(review, 1, "undo")).toBeNull();
  });

  it("undoes a new cell's only change to empty code", () => {
    expect(decideChange({ previousSource: "", source: "x\ny" }, 1, "undo")?.source).toBe("");
  });

  it("settles every review, one change at a time", () => {
    const code = fc.array(fc.constantFrom("a", "b", "c", "", "}"), { minLength: 1, maxLength: 12 });
    fc.assert(
      fc.property(code, code, fc.infiniteStream(fc.nat()), (before, after, picks) => {
        const start = { previousSource: before.join("\n"), source: after.join("\n") };
        for (const decision of ["keep", "undo"] as const) {
          let now = start;
          for (let left = reviewChanges(now.previousSource, now.source); left.length > 0;) {
            const pick = left[Number(picks.next().value) % left.length];
            const next = pick === undefined ? null : decideChange(now, pick.line, decision);
            if (next === null) throw new Error("a change was not found by its own line");
            now = next;
            const rest = reviewChanges(now.previousSource, now.source);
            expect(rest.length).toBeLessThan(left.length);
            left = rest;
          }
          expect(now.source).toBe(decision === "keep" ? start.source : start.previousSource);
          expect(now.previousSource).toBe(now.source);
        }
      }),
    );
  });
});
