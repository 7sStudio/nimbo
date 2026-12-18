// Unit tests for fastScroll: quartic ease-out curve monotonicity & high initial velocity,
// reduced-motion & tiny-distance instant completion, symmetric down/up animation, and immediate
// cancellation on manual wheel/touchstart/pointerdown or re-entry.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cancelFastScroll,
  easeOutQuart,
  FAST_SCROLL_DURATION_MS,
  FAST_SCROLL_INSTANT_PX,
  fastScrollIntoView,
  fastScrollTo,
} from "./fastScroll.js";

function makeScroller(initialTop = 0, clientHeight = 800, scrollHeight = 5000): HTMLElement {
  let scrollTop = initialTop;
  const el = document.createElement("div");
  Object.defineProperties(el, {
    clientHeight: { configurable: true, get: () => clientHeight },
    scrollHeight: { configurable: true, get: () => scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    },
  });
  el.getBoundingClientRect = () => new DOMRect(0, 0, 900, clientHeight);
  return el;
}

function mockRaf() {
  let now = 0;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });

  const stepTo = (ms: number) => {
    now = ms;
    const pending = [...callbacks.entries()];
    callbacks.clear();
    for (const [, cb] of pending) cb(now);
  };

  return {
    stepTo,
    pendingCount: () => callbacks.size,
  };
}

function mockReducedMotion(matches: boolean): void {
  vi.spyOn(globalThis, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion") ? matches : false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("easeOutQuart", () => {
  it("clamps bounds, is strictly monotonically increasing, and launches with high initial velocity", () => {
    expect(easeOutQuart(-0.5)).toBe(0);
    expect(easeOutQuart(0)).toBe(0);
    expect(easeOutQuart(1)).toBe(1);
    expect(easeOutQuart(1.5)).toBe(1);

    const samples = [0, 0.1, 0.25, 0.4, 0.5, 0.75, 0.9, 1].map(easeOutQuart);
    for (let i = 1; i < samples.length; i += 1) {
      expect(samples[i] ?? 0).toBeGreaterThan(samples[i - 1] ?? -1);
    }

    // Quartic ease-out covers >65% of the distance in the first quarter and >93% by halfway,
    // decelerating smoothly in the final quarter.
    const firstQuarter = easeOutQuart(0.25) - easeOutQuart(0);
    const lastQuarter = easeOutQuart(1) - easeOutQuart(0.75);
    expect(firstQuarter).toBeGreaterThan(0.65);
    expect(easeOutQuart(0.5)).toBeGreaterThan(0.93);
    expect(firstQuarter).toBeGreaterThan(lastQuarter * 10);
  });
});

describe("fastScrollTo", () => {
  it("animates rapidly downward and upward with ease-out deceleration and lands accurately on target", () => {
    mockReducedMotion(false);
    const raf = mockRaf();
    const scroller = makeScroller(0, 800, 5000);
    const onCompleteDown = vi.fn();

    fastScrollTo(scroller, 2400, { onComplete: onCompleteDown });
    expect(raf.pendingCount()).toBe(1);

    // Quarter of the way through time -> already well past 65% of distance.
    raf.stepTo(FAST_SCROLL_DURATION_MS * 0.25);
    expect(scroller.scrollTop).toBeCloseTo(2400 * easeOutQuart(0.25), 5);
    expect(scroller.scrollTop).toBeGreaterThan(1600);
    expect(onCompleteDown).not.toHaveBeenCalled();

    // Halfway through time -> >93% of distance.
    raf.stepTo(FAST_SCROLL_DURATION_MS * 0.5);
    expect(scroller.scrollTop).toBeCloseTo(2400 * easeOutQuart(0.5), 5);
    expect(scroller.scrollTop).toBeGreaterThan(2200);

    // Final frame lands exactly on target and cleans up.
    raf.stepTo(FAST_SCROLL_DURATION_MS);
    expect(scroller.scrollTop).toBe(2400);
    expect(onCompleteDown).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);

    // Symmetrically scroll back UP from 2400 to 0.
    const onCompleteUp = vi.fn();
    fastScrollTo(scroller, 0, { onComplete: onCompleteUp });
    raf.stepTo(FAST_SCROLL_DURATION_MS + FAST_SCROLL_DURATION_MS * 0.25);
    expect(scroller.scrollTop).toBeLessThan(800);

    raf.stepTo(FAST_SCROLL_DURATION_MS * 2);
    expect(scroller.scrollTop).toBe(0);
    expect(onCompleteUp).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
  });

  it("completes immediately when prefers-reduced-motion is enabled, instant is true, or distance is tiny", () => {
    const raf = mockRaf();

    // Reduced motion -> instant jump, no rAF scheduled.
    mockReducedMotion(true);
    const scrollerA = makeScroller(0, 800, 5000);
    const doneA = vi.fn();
    fastScrollTo(scrollerA, 3000, { onComplete: doneA });
    expect(scrollerA.scrollTop).toBe(3000);
    expect(doneA).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);

    // Tiny distance -> instant jump even with motion allowed.
    mockReducedMotion(false);
    const scrollerB = makeScroller(500, 800, 5000);
    const doneB = vi.fn();
    fastScrollTo(scrollerB, 500 + FAST_SCROLL_INSTANT_PX, { onComplete: doneB });
    expect(scrollerB.scrollTop).toBe(500 + FAST_SCROLL_INSTANT_PX);
    expect(doneB).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);

    // Explicit instant option -> immediate jump.
    const scrollerC = makeScroller(0, 800, 5000);
    const doneC = vi.fn();
    fastScrollTo(scrollerC, 1800, { instant: true, onComplete: doneC });
    expect(scrollerC.scrollTop).toBe(1800);
    expect(doneC).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
  });

  it.each(["wheel", "touchstart", "pointerdown"] as const)(
    "cancels immediately on user %s input without fighting the user",
    (eventType) => {
      mockReducedMotion(false);
      const raf = mockRaf();
      const scroller = makeScroller(0, 800, 5000);
      const onComplete = vi.fn();
      const onCancel = vi.fn();

      fastScrollTo(scroller, 2000, { onComplete, onCancel });
      raf.stepTo(40);
      const stoppedAt = scroller.scrollTop;
      expect(stoppedAt).toBeGreaterThan(0);

      scroller.dispatchEvent(new Event(eventType, { bubbles: true }));
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onComplete).not.toHaveBeenCalled();
      expect(raf.pendingCount()).toBe(0);

      // Subsequent frames do not move scrollTop.
      raf.stepTo(200);
      expect(scroller.scrollTop).toBe(stoppedAt);
    },
  );

  it("cancels an in-flight animation when a new scroll starts on the same container or cancelFastScroll is called", () => {
    mockReducedMotion(false);
    const raf = mockRaf();
    const scroller = makeScroller(0, 800, 5000);
    const firstCancel = vi.fn();
    const secondComplete = vi.fn();

    fastScrollTo(scroller, 3000, { onCancel: firstCancel });
    raf.stepTo(40);
    expect(firstCancel).not.toHaveBeenCalled();

    // Re-entry to a new target cancels the first animation and starts the second.
    fastScrollTo(scroller, 100, { onComplete: secondComplete });
    expect(firstCancel).toHaveBeenCalledTimes(1);

    raf.stepTo(40 + FAST_SCROLL_DURATION_MS);
    expect(scroller.scrollTop).toBe(100);
    expect(secondComplete).toHaveBeenCalledTimes(1);

    // Explicit cancelFastScroll stops an active animation.
    const thirdCancel = vi.fn();
    fastScrollTo(scroller, 2000, { onCancel: thirdCancel });
    cancelFastScroll(scroller);
    expect(thirdCancel).toHaveBeenCalledTimes(1);
    expect(raf.pendingCount()).toBe(0);
  });

  it("clamps targets to [0, scrollHeight - clientHeight]", () => {
    mockReducedMotion(true);
    const scroller = makeScroller(100, 800, 2000);
    fastScrollTo(scroller, 9999);
    expect(scroller.scrollTop).toBe(1200);
    fastScrollTo(scroller, -500);
    expect(scroller.scrollTop).toBe(0);
  });
});

describe("fastScrollIntoView", () => {
  it("computes nearest and start offsets inside a scroll container and animates smoothly", () => {
    mockReducedMotion(false);
    const raf = mockRaf();
    const scroller = makeScroller(200, 800, 4000);
    const item = document.createElement("div");
    scroller.append(item);
    item.getBoundingClientRect = () => new DOMRect(0, 1200, 860, 100);

    fastScrollIntoView(item, { scroller, block: "start", marginTop: 16 });
    raf.stepTo(FAST_SCROLL_DURATION_MS);
    expect(scroller.scrollTop).toBe(200 + 1200 - 16);

    // Item above viewport with block="nearest" scrolls upward to bring its top into view.
    scroller.scrollTop = 1800;
    item.getBoundingClientRect = () => new DOMRect(0, -300, 860, 100);
    fastScrollIntoView(item, { scroller, block: "nearest" });
    raf.stepTo(FAST_SCROLL_DURATION_MS * 2);
    expect(scroller.scrollTop).toBe(1500);
  });
});
