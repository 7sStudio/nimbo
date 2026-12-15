// Tests useSearch.ts: the counter, stepping with wrap-around, the error of a bad regex, the focus that hides what has
// no match until "show all", and a new query starting over at its first match.
import { describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";

import { useSearch } from "./useSearch.js";

const json = { customer: "cus_1", list: ["cus_2", "x"], other: 1 };

describe("useSearch", () => {
  it("counts, steps around the matches and folds the rest", async () => {
    const search = useSearch({ json: ref(json), timeZone: ref("UTC"), initial: "cus" });
    expect(search.counter.value).toBe("1 / 3");
    search.text.value = "cus_";
    await nextTick();
    expect(search.counter.value).toBe("1 / 2");
    expect(search.move(1)).toEqual(["list", 0]);
    expect(search.move(1)).toEqual(["customer"]);
    expect(search.move(-1)).toEqual(["list", 0]);
    expect(search.focus.value?.only).toBe(true);
    search.showAll.value = true;
    expect(search.focus.value?.only).toBe(false);
    expect(search.matches.value?.get("$.customer")).toHaveLength(1);
    search.text.value = "nowhere";
    await nextTick();
    expect([search.counter.value, search.current.value]).toEqual(["0", undefined]);
  });

  it("reports a bad regular expression and has nothing to step to", () => {
    const search = useSearch({ json: ref(json), timeZone: ref(undefined) });
    expect([search.counter.value, search.focus.value]).toEqual(["", undefined]);
    search.text.value = "/(/";
    expect(search.error.value).toMatch(/regular expression/i);
    expect(search.move(1)).toBeUndefined();
  });

  it("searches keys only when the scope says so", () => {
    const search = useSearch({ json: ref(json), timeZone: ref("UTC"), initial: "cus" });
    search.scope.value = "keys";
    expect(search.matches.value?.size).toBe(1);
  });

  it("debounces typing on large inputs and clears immediately", async () => {
    vi.useFakeTimers();
    const scope = effectScope();
    try {
      const large = Array.from({ length: 2500 }, (_, i) => ({
        id: i,
        tag: i === 2499 ? "needle" : "x",
      }));
      const search = scope.run(() => useSearch({ json: ref(large), timeZone: ref("UTC") }));
      expect(search).toBeDefined();
      if (!search) return;

      search.text.value = "needle";
      expect(search.counter.value).toBe("");
      await vi.advanceTimersByTimeAsync(120);
      expect(search.counter.value).toBe("1 / 1");

      search.text.value = "";
      expect(search.counter.value).toBe("");
    } finally {
      scope.stop();
      vi.useRealTimers();
    }
  });
});
