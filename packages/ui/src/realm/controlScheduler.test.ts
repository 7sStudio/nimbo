import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createControlScheduler } from "./controlScheduler.js";

describe("createControlScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces rapid slider drags and coalesces updates arriving while a run is in flight", async () => {
    const batches: string[][] = [];
    const resolvers: (() => void)[] = [];
    const scheduler = createControlScheduler(
      (cells) =>
        new Promise<void>((resolve) => {
          batches.push([...cells]);
          resolvers.push(resolve);
        }),
      80,
    );

    // 10 rapid non-immediate events inside one debounce window -> single run after 80ms.
    for (let i = 0; i < 10; i += 1) {
      scheduler.schedule("c_slider", false);
      vi.advanceTimersByTime(10);
    }
    expect(batches).toHaveLength(0);
    vi.advanceTimersByTime(80);
    expect(batches).toEqual([["c_slider"]]);

    // 25 more slider drag ticks while the first run is still in flight -> coalesced into ONE follow-up run.
    for (let i = 0; i < 25; i += 1) {
      scheduler.schedule("c_slider", false);
      vi.advanceTimersByTime(80);
    }
    expect(batches).toHaveLength(1);

    // Settling the first run triggers exactly one coalesced rerun.
    resolvers.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(batches).toEqual([["c_slider"], ["c_slider"]]);

    resolvers.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(batches).toHaveLength(2);
  });

  it("clears pending timers on clearCell, clearAll, and dispose", () => {
    const batches: string[][] = [];
    const scheduler = createControlScheduler((cells) => {
      batches.push([...cells]);
      return Promise.resolve();
    }, 80);

    scheduler.schedule("c_a", false);
    scheduler.schedule("c_b", false);
    scheduler.clearCell("c_a");
    vi.advanceTimersByTime(80);
    expect(batches).toEqual([["c_b"]]);

    scheduler.schedule("c_a", false);
    scheduler.schedule("c_b", false);
    scheduler.clearAll();
    vi.advanceTimersByTime(200);
    expect(batches).toEqual([["c_b"]]);

    scheduler.schedule("c_a", false);
    scheduler.dispose();
    scheduler.schedule("c_b", true);
    vi.advanceTimersByTime(200);
    expect(batches).toEqual([["c_b"]]);
  });
});
