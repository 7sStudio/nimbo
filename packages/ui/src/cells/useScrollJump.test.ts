// Unit and DOM tests for the long code cell floating jump pill: pure geometry thresholds,
// downward & upward scroll activation, fast ease-out jump animation, click suppression + re-arming,
// and DOM/component integration with `#page`, `[data-cell]`, `[data-part="outputs"]`, and
// `[data-part="run-error"]`.
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";

import ScrollJumpButton from "./ScrollJumpButton.vue";
import type { CellScrollGeometry, ViewportMetrics } from "./useScrollJump.js";
import {
  beginScrollJump,
  CELL_TOP_MARGIN_PX,
  DOWNWARD_SCROLL_TRIGGER_PX,
  END_BOTTOM_MARGIN_PX,
  findLongCellJump,
  findLongCellTopJump,
  initialScrollJumpState,
  MIN_LONG_CODE_PX,
  MIN_LONG_VIEWPORT_RATIO,
  MIN_REMAINING_BELOW_PX,
  MIN_SCROLLED_PAST_TOP_PX,
  RESULT_TOP_MARGIN_PX,
  stepScrollJump,
  UPWARD_SCROLL_TRIGGER_PX,
  useScrollJump,
} from "./useScrollJump.js";

function cellAtScroll(
  spec: {
    readonly id: string;
    readonly codeStart: number;
    readonly codeHeight: number;
    readonly resultHeight?: number;
  },
  scrollTop: number,
  viewportTop = 0,
): CellScrollGeometry {
  const codeTop = viewportTop + spec.codeStart - scrollTop;
  const codeBottom = codeTop + spec.codeHeight;
  const hasResult = spec.resultHeight !== undefined;
  return {
    id: spec.id,
    cellTop: codeTop,
    codeTop,
    codeBottom,
    cellBottom: codeBottom + (spec.resultHeight ?? 0),
    resultTop: hasResult ? codeBottom : null,
  };
}

const flushFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });

describe("findLongCellJump & findLongCellTopJump", () => {
  const viewport = (scrollTop = 0, height = 800, top = 0): ViewportMetrics => ({
    top,
    height,
    scrollTop,
  });

  it("never triggers for short code cells", () => {
    // Below MIN_LONG_CODE_PX even on a very small viewport
    const smallViewportCell: CellScrollGeometry = {
      id: "c_short_small",
      codeTop: -150,
      codeBottom: -150 + (MIN_LONG_CODE_PX - 10),
      cellBottom: -150 + (MIN_LONG_CODE_PX - 10),
      resultTop: null,
    };
    expect(findLongCellJump([smallViewportCell], viewport(150, 120))).toBeNull();
    expect(findLongCellTopJump([smallViewportCell], viewport(150, 120))).toBeNull();

    // Below viewportHeight * MIN_LONG_VIEWPORT_RATIO on a tall viewport
    const tallViewport = 1000;
    const underRatioHeight = Math.floor(tallViewport * MIN_LONG_VIEWPORT_RATIO) - 10;
    const underRatioCell: CellScrollGeometry = {
      id: "c_short_tall",
      codeTop: -200,
      codeBottom: -200 + underRatioHeight,
      cellBottom: 1500,
      resultTop: null,
    };
    expect(findLongCellJump([underRatioCell], viewport(200, tallViewport))).toBeNull();
    expect(findLongCellTopJump([underRatioCell], viewport(200, tallViewport))).toBeNull();
  });

  it("requires both scrolledPastTop >= 140px and remainingBelow >= 140px for downward jump", () => {
    const spec = { id: "c_long", codeStart: 0, codeHeight: 1600, resultHeight: 200 };

    // Just barely under MIN_SCROLLED_PAST_TOP_PX
    expect(
      findLongCellJump(
        [cellAtScroll(spec, MIN_SCROLLED_PAST_TOP_PX - 1)],
        viewport(MIN_SCROLLED_PAST_TOP_PX - 1, 800),
      ),
    ).toBeNull();

    // Exactly at MIN_SCROLLED_PAST_TOP_PX with plenty below
    expect(
      findLongCellJump(
        [cellAtScroll(spec, MIN_SCROLLED_PAST_TOP_PX)],
        viewport(MIN_SCROLLED_PAST_TOP_PX, 800),
      ),
    ).toEqual({
      cellId: "c_long",
      kind: "result",
      direction: "down",
      label: "Scroll to result",
      targetScrollTop: 1600 - RESULT_TOP_MARGIN_PX,
    });

    // Near the result: remainingBelow just under MIN_REMAINING_BELOW_PX
    const nearResultScroll = 1600 - 800 - (MIN_REMAINING_BELOW_PX - 1);
    expect(
      findLongCellJump([cellAtScroll(spec, nearResultScroll)], viewport(nearResultScroll, 800)),
    ).toBeNull();
  });

  it("returns 'Scroll to top' when scrolled past top inside a long cell (including its result)", () => {
    const spec = { id: "c_long", codeStart: 200, codeHeight: 1600, resultHeight: 240 };

    // Under threshold -> null
    expect(findLongCellTopJump([cellAtScroll(spec, 300)], viewport(300, 800))).toBeNull();

    // Deep inside code -> targets cell top with CELL_TOP_MARGIN_PX breathing room
    expect(findLongCellTopJump([cellAtScroll(spec, 900)], viewport(900, 800))).toEqual({
      cellId: "c_long",
      kind: "top",
      direction: "up",
      label: "Scroll to top",
      targetScrollTop: 200 - CELL_TOP_MARGIN_PX,
    });

    // Viewing the result at the bottom of the long cell -> still offers Scroll to top
    expect(findLongCellTopJump([cellAtScroll(spec, 1784)], viewport(1784, 800))).toEqual({
      cellId: "c_long",
      kind: "top",
      direction: "up",
      label: "Scroll to top",
      targetScrollTop: 200 - CELL_TOP_MARGIN_PX,
    });
  });

  it("returns 'Scroll to end' with cell-bottom alignment when the cell has no result", () => {
    const spec = { id: "c_no_res", codeStart: 100, codeHeight: 1800 };
    const scrollTop = 300;
    const target = findLongCellJump([cellAtScroll(spec, scrollTop)], viewport(scrollTop, 800));
    expect(target).toEqual({
      cellId: "c_no_res",
      kind: "end",
      direction: "down",
      label: "Scroll to end",
      targetScrollTop: 1900 - 800 + END_BOTTOM_MARGIN_PX,
    });
  });

  it("accounts for non-zero viewport top offset when computing targetScrollTop", () => {
    const spec = { id: "c_offset", codeStart: 0, codeHeight: 1600, resultHeight: 120 };
    const scrollTop = 300;
    const viewportTop = 72;
    const target = findLongCellJump(
      [cellAtScroll(spec, scrollTop, viewportTop)],
      viewport(scrollTop, 800, viewportTop),
    );
    expect(target).toEqual({
      cellId: "c_offset",
      kind: "result",
      direction: "down",
      label: "Scroll to result",
      targetScrollTop: 1600 - RESULT_TOP_MARGIN_PX,
    });
  });
});

describe("stepScrollJump state machine", () => {
  const longWithResult = { id: "c_long", codeStart: 0, codeHeight: 2000, resultHeight: 240 };
  const secondLongNoResult = { id: "c_second", codeStart: 2300, codeHeight: 1900 };
  const vp = (scrollTop: number): ViewportMetrics => ({ top: 0, height: 800, scrollTop });

  it("does not trigger statically before scrolling, then triggers past 120px downward or upward", () => {
    // Open already deep inside the long cell: zero delta must stay hidden.
    let state = initialScrollJumpState(400);
    state = stepScrollJump(state, [cellAtScroll(longWithResult, 400)], vp(400));
    expect(state.target).toBeNull();

    // Scroll down less than DOWNWARD_SCROLL_TRIGGER_PX -> still hidden.
    const smallStep = 400 + (DOWNWARD_SCROLL_TRIGGER_PX - 20);
    state = stepScrollJump(state, [cellAtScroll(longWithResult, smallStep)], vp(smallStep));
    expect(state.target).toBeNull();

    // Scroll down past threshold -> activates with "Scroll to result".
    const pastThreshold = smallStep + 30;
    state = stepScrollJump(state, [cellAtScroll(longWithResult, pastThreshold)], vp(pastThreshold));
    expect(state.target?.label).toBe("Scroll to result");
    expect(state.target?.direction).toBe("down");
    expect(state.target?.cellId).toBe("c_long");

    // Scroll up past UPWARD_SCROLL_TRIGGER_PX -> switches to "Scroll to top".
    const backUp = pastThreshold - (UPWARD_SCROLL_TRIGGER_PX + 20);
    state = stepScrollJump(state, [cellAtScroll(longWithResult, backUp)], vp(backUp));
    expect(state.target?.label).toBe("Scroll to top");
    expect(state.target?.direction).toBe("up");
    expect(state.target?.cellId).toBe("c_long");
  });

  it("hides immediately on down and up jump clicks, ignores animation frames, and re-arms cleanly", () => {
    let state = initialScrollJumpState(0);
    state = stepScrollJump(state, [cellAtScroll(longWithResult, 200)], vp(200));
    expect(state.target).toEqual({
      cellId: "c_long",
      kind: "result",
      direction: "down",
      label: "Scroll to result",
      targetScrollTop: 2000 - RESULT_TOP_MARGIN_PX,
    });

    const clickedDown = state.target;
    expect(clickedDown).not.toBeNull();
    if (clickedDown === null) return;

    // Click immediately hides and arms downward jump guard.
    state = beginScrollJump(state, clickedDown);
    expect(state.target).toBeNull();

    // Intermediate animation frames moving downward never re-show the pill.
    for (const pos of [600, 1200, 1700]) {
      state = stepScrollJump(state, [cellAtScroll(longWithResult, pos)], vp(pos));
      expect(state.target).toBeNull();
    }

    // Arrival at the result clears the jump guard cleanly.
    const arrived = clickedDown.targetScrollTop;
    state = stepScrollJump(state, [cellAtScroll(longWithResult, arrived)], vp(arrived));
    expect(state.target).toBeNull();
    expect(state.jumpingTargetScrollTop).toBeNull();

    // User scrolls back up from result -> shows "Scroll to top" once >= 120px upward.
    state = stepScrollJump(state, [cellAtScroll(longWithResult, arrived - 60)], vp(arrived - 60));
    expect(state.target).toBeNull();
    state = stepScrollJump(state, [cellAtScroll(longWithResult, arrived - 160)], vp(arrived - 160));
    expect(state.target).toEqual({
      cellId: "c_long",
      kind: "top",
      direction: "up",
      label: "Scroll to top",
      targetScrollTop: 0,
    });

    // Click "Scroll to top" -> hides immediately and suppresses during upward animation.
    const clickedUp = state.target;
    if (clickedUp === null) return;
    state = beginScrollJump(state, clickedUp);
    expect(state.target).toBeNull();

    for (const pos of [1100, 400]) {
      state = stepScrollJump(state, [cellAtScroll(longWithResult, pos)], vp(pos));
      expect(state.target).toBeNull();
    }

    // Arrival at cell top clears state.
    state = stepScrollJump(state, [cellAtScroll(longWithResult, 0)], vp(0));
    expect(state.target).toBeNull();
    expect(state.jumpingTargetScrollTop).toBeNull();

    // Scrolling down again inside the same cell re-triggers "Scroll to result".
    state = stepScrollJump(state, [cellAtScroll(longWithResult, 220)], vp(220));
    expect(state.target?.label).toBe("Scroll to result");
  });

  it("hides when scrolling manually to the result or top, and switches cleanly to another long cell", () => {
    const specs = [longWithResult, secondLongNoResult];
    const at = (scrollTop: number) => specs.map((spec) => cellAtScroll(spec, scrollTop));

    let state = initialScrollJumpState(0);
    state = stepScrollJump(state, at(220), vp(220));
    expect(state.target?.cellId).toBe("c_long");

    // Scrolling manually up to the top of the cell hides it.
    state = stepScrollJump(state, at(40), vp(40));
    expect(state.target).toBeNull();

    // Re-enter cell 1, then manually reach its result -> hides downward pill automatically.
    state = stepScrollJump(state, at(260), vp(260));
    expect(state.target?.cellId).toBe("c_long");
    state = stepScrollJump(state, at(1300), vp(1300));
    expect(state.target).toBeNull();

    // Scroll into second long cell (no result) -> activates "Scroll to end".
    state = stepScrollJump(state, at(2500), vp(2500));
    expect(state.target).toEqual({
      cellId: "c_second",
      kind: "end",
      direction: "down",
      label: "Scroll to end",
      targetScrollTop: 4200 - 800 + END_BOTTOM_MARGIN_PX,
    });
  });
});

describe("useScrollJump composable & ScrollJumpButton DOM integration", () => {
  const mountedContainers: HTMLElement[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const el of mountedContainers.splice(0)) el.remove();
  });

  type DomCellSpec = {
    readonly id: string;
    readonly codeStart: number;
    readonly codeHeight: number;
    readonly resultKind?: "outputs" | "run-error";
    readonly resultHeight?: number;
    readonly folded?: boolean;
    readonly markdown?: boolean;
  };

  function setupPage(specs: readonly DomCellSpec[], viewportHeight = 800) {
    let scrollTop = 0;
    const totalScrollHeight = Math.max(
      viewportHeight + 1000,
      ...specs.map((s) => s.codeStart + s.codeHeight + (s.resultHeight ?? 0) + viewportHeight),
    );

    const page = document.createElement("main");
    page.id = "page";
    Object.defineProperties(page, {
      clientHeight: { configurable: true, get: () => viewportHeight },
      scrollHeight: { configurable: true, get: () => totalScrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });
    page.getBoundingClientRect = () => new DOMRect(0, 0, 900, viewportHeight);

    const list = document.createElement("ol");
    list.dataset.testid = "cell-list";

    for (const spec of specs) {
      const li = document.createElement("li");
      li.dataset.cell = spec.id;

      const article = document.createElement("article");
      article.dataset.part = spec.markdown === true ? "markdown-card" : "card";
      if (spec.folded === true) article.dataset.folded = "";

      const totalHeight = spec.codeHeight + (spec.resultHeight ?? 0);
      article.getBoundingClientRect = () =>
        new DOMRect(0, spec.codeStart - scrollTop, 860, totalHeight);

      if (spec.folded !== true) {
        const editor = document.createElement("div");
        editor.dataset.part = "editor";
        editor.getBoundingClientRect = () =>
          new DOMRect(0, spec.codeStart - scrollTop, 860, spec.codeHeight);
        article.append(editor);
      }

      if (spec.resultKind !== undefined && spec.folded !== true) {
        const res = document.createElement(spec.resultKind === "run-error" ? "section" : "div");
        res.dataset.part = spec.resultKind;
        res.getBoundingClientRect = () =>
          new DOMRect(
            0,
            spec.codeStart + spec.codeHeight - scrollTop,
            860,
            spec.resultHeight ?? 120,
          );
        article.append(res);
      }

      li.append(article);
      list.append(li);
    }

    const host = document.createElement("div");
    page.append(list, host);
    document.body.append(page);
    mountedContainers.push(page);

    const scrollTo = async (nextScrollTop: number) => {
      scrollTop = nextScrollTop;
      page.dispatchEvent(new Event("scroll"));
      await flushFrame();
      await nextTick();
    };

    const Harness = defineComponent({
      setup() {
        const listRef = ref<HTMLElement | null>(list);
        const scrollJump = useScrollJump(listRef);
        return () =>
          h(ScrollJumpButton, {
            target: scrollJump.target.value,
            onJump: () => {
              scrollJump.jump();
            },
          });
      },
    });

    const wrapper = mount(Harness, { attachTo: host });
    return {
      page,
      wrapper,
      scrollTo,
      getScrollTop: () => scrollTop,
    };
  }

  it("jumps fast to result, then shows 'Scroll to top' on upward scroll and jumps back to cell top", async () => {
    const { wrapper, scrollTo, getScrollTop } = setupPage([
      { id: "c_short", codeStart: 0, codeHeight: 200, resultKind: "outputs", resultHeight: 80 },
      {
        id: "c_long",
        codeStart: 300,
        codeHeight: 2000,
        resultKind: "outputs",
        resultHeight: 220,
      },
    ]);

    // Hidden initially before any scrolling.
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);

    // Scrolling through the short cell never triggers the pill.
    await scrollTo(180);
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);

    // Scrolling past 140px into the long cell with >= 120px downward scroll activates the pill.
    await scrollTo(500);
    const downBtn = wrapper.find('[data-testid="scroll-jump"]');
    expect(downBtn.exists()).toBe(true);
    expect(downBtn.text()).toBe("Scroll to result");
    expect(downBtn.attributes("data-jump-kind")).toBe("result");
    expect(downBtn.attributes("data-jump-direction")).toBe("down");

    // Clicking hides the pill immediately and fast-scrolls to result top (16px top margin).
    await downBtn.trigger("click");
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);
    await vi.waitFor(() => {
      expect(getScrollTop()).toBe(2300 - RESULT_TOP_MARGIN_PX);
    });

    // Notify scroll observer at arrived position -> remains hidden.
    await scrollTo(2300 - RESULT_TOP_MARGIN_PX);
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);

    // User scrolls back up past 120px inside the long cell -> shows "Scroll to top".
    await scrollTo(1800);
    const upBtn = wrapper.find('[data-testid="scroll-jump"]');
    expect(upBtn.exists()).toBe(true);
    expect(upBtn.text()).toBe("Scroll to top");
    expect(upBtn.attributes("data-jump-kind")).toBe("top");
    expect(upBtn.attributes("data-jump-direction")).toBe("up");

    // Clicking "Scroll to top" hides the pill and fast-scrolls to the cell's top.
    await upBtn.trigger("click");
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);
    await vi.waitFor(() => {
      expect(getScrollTop()).toBe(300 - CELL_TOP_MARGIN_PX);
    });

    // Scrolling down again inside the cell re-triggers "Scroll to result".
    await scrollTo(300 - CELL_TOP_MARGIN_PX);
    await scrollTo(650);
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="scroll-jump"]').text()).toBe("Scroll to result");

    wrapper.unmount();
  });

  it("shows 'Scroll to result' for a long code cell with a run-error block and 'Scroll to end' when there is no result", async () => {
    const { wrapper, scrollTo, getScrollTop } = setupPage([
      {
        id: "c_error",
        codeStart: 0,
        codeHeight: 1600,
        resultKind: "run-error",
        resultHeight: 160,
      },
      { id: "c_end", codeStart: 1800, codeHeight: 1700 },
    ]);

    await scrollTo(200);
    expect(wrapper.find('[data-testid="scroll-jump"]').text()).toBe("Scroll to result");

    await scrollTo(2050);
    const endButton = wrapper.find('[data-testid="scroll-jump"]');
    expect(endButton.exists()).toBe(true);
    expect(endButton.text()).toBe("Scroll to end");
    expect(endButton.attributes("data-jump-kind")).toBe("end");

    await endButton.trigger("click");
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);
    await vi.waitFor(() => {
      expect(getScrollTop()).toBe(3500 - 800 + END_BOTTOM_MARGIN_PX);
    });

    wrapper.unmount();
  });

  it("ignores folded cells and markdown cells, and removes scroll listeners on unmount", async () => {
    const { page, wrapper, scrollTo } = setupPage([
      { id: "c_md", codeStart: 0, codeHeight: 1800, markdown: true },
      { id: "c_folded", codeStart: 1900, codeHeight: 1800, folded: true },
    ]);
    const removeSpy = vi.spyOn(page, "removeEventListener");

    await scrollTo(300);
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);

    await scrollTo(2200);
    expect(wrapper.find('[data-testid="scroll-jump"]').exists()).toBe(false);

    wrapper.unmount();
    expect(removeSpy).toHaveBeenCalledWith("scroll", expect.any(Function));
  });
});
