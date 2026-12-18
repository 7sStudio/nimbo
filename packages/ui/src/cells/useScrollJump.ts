// Floating jump-pill geometry and scroll tracking for very long code cells: detects when the user
// is actively scrolling down toward a cell's result/end OR actively scrolling up toward the cell's
// top, jumps via fast quartic ease-out scrolling, suppresses re-triggering while the jump animates,
// and re-arms cleanly once the user arrives, reverses direction, or leaves the cell.
import type { Ref } from "vue";
import { onBeforeUnmount, ref, watch } from "vue";

import { cancelFastScroll, fastScrollTo, findScrollContainer } from "../composables/fastScroll.js";

/** Minimum code region height (px) to qualify as a very long code cell. */
export const MIN_LONG_CODE_PX = 480;

/** Minimum fraction of viewport height a code region must cover to qualify as very long. */
export const MIN_LONG_VIEWPORT_RATIO = 0.85;

/** Minimum px scrolled past the top of a long cell's code region before showing the pill. */
export const MIN_SCROLLED_PAST_TOP_PX = 140;

/** Minimum px remaining below the viewport bottom to the result top or cell bottom. */
export const MIN_REMAINING_BELOW_PX = 140;

/** Accumulated downward scroll distance (px) inside a long cell required to trigger the down pill. */
export const DOWNWARD_SCROLL_TRIGGER_PX = 120;

/** Accumulated upward scroll distance (px) inside a long cell required to trigger the up pill. */
export const UPWARD_SCROLL_TRIGGER_PX = 120;

/** Accumulated opposite-direction scroll distance (px) while visible before hiding the pill. */
const DIRECTION_HIDE_PX = 80;

/** Top breathing room (px) above the result block or cell top when jumping. */
export const RESULT_TOP_MARGIN_PX = 16;

/** Top breathing room (px) above the cell header when jumping up to a long cell's top. */
export const CELL_TOP_MARGIN_PX = 16;

/** Bottom breathing room (px) below the cell card when jumping to a cell's end. */
export const END_BOTTOM_MARGIN_PX = 48;

/** Pixel tolerance when checking whether an animated jump scroll has arrived at its target. */
const JUMP_ARRIVAL_TOLERANCE_PX = 4;

/** Safety timeout (ms) for clearing the jump guard if scroll settles early without a final event. */
const JUMP_GUARD_TIMEOUT_MS = 350;

const RESULT_SELECTOR =
  '[data-part="outputs"], [data-part="run-error"], [data-part="result"], [data-testid="run-error"], .jsnb-ov';

export type ViewportMetrics = {
  readonly top: number;
  readonly height: number;
  readonly scrollTop: number;
};

export type CellScrollGeometry = {
  readonly id: string;
  readonly cellTop?: number;
  readonly codeTop: number;
  readonly codeBottom: number;
  readonly cellBottom: number;
  readonly resultTop: number | null;
};

type ScrollJumpKind = "result" | "end" | "top";
type ScrollJumpDirection = "down" | "up";

export type ScrollJumpTarget = {
  readonly cellId: string;
  readonly kind: ScrollJumpKind;
  readonly direction: ScrollJumpDirection;
  readonly label: "Scroll to result" | "Scroll to end" | "Scroll to top";
  readonly targetScrollTop: number;
};

export type ScrollJumpState = {
  readonly lastScrollTop: number | null;
  readonly trackedCellId: string | null;
  readonly downwardScrollPx: number;
  readonly upwardScrollPx: number;
  readonly suppressedCellId: string | null;
  readonly suppressedDirection: ScrollJumpDirection | null;
  readonly jumpingTargetScrollTop: number | null;
  readonly jumpingDirection: ScrollJumpDirection | null;
  readonly target: ScrollJumpTarget | null;
};

type ActiveLongCell = {
  readonly id: string;
  readonly scrolledPastTop: number;
  readonly remainingCellHeight: number;
};

function isLongCodeHeight(codeHeight: number, viewportHeight: number): boolean {
  if (viewportHeight <= 0 || !Number.isFinite(codeHeight) || !Number.isFinite(viewportHeight)) {
    return false;
  }
  return codeHeight >= Math.max(MIN_LONG_CODE_PX, viewportHeight * MIN_LONG_VIEWPORT_RATIO);
}

/**
 * Finds the very long code cell currently spanning the viewport that qualifies for a downward jump
 * pill, or null when no cell meets the tall-code, scrolled-in, and remaining-below thresholds.
 */
export function findLongCellJump(
  cells: readonly CellScrollGeometry[],
  viewport: ViewportMetrics,
): ScrollJumpTarget | null {
  if (viewport.height <= 0) return null;
  const viewportBottom = viewport.top + viewport.height;

  for (const cell of cells) {
    const codeHeight = cell.codeBottom - cell.codeTop;
    if (!isLongCodeHeight(codeHeight, viewport.height)) continue;

    const scrolledPastTop = viewport.top - cell.codeTop;
    if (scrolledPastTop < MIN_SCROLLED_PAST_TOP_PX) continue;

    const hasResult = cell.resultTop !== null;
    const targetEdge = hasResult ? cell.resultTop : cell.cellBottom;
    const remainingBelow = targetEdge - viewportBottom;
    if (remainingBelow < MIN_REMAINING_BELOW_PX) continue;

    const targetScrollTop = hasResult
      ? Math.max(0, viewport.scrollTop + (targetEdge - viewport.top) - RESULT_TOP_MARGIN_PX)
      : Math.max(0, viewport.scrollTop + (targetEdge - viewportBottom) + END_BOTTOM_MARGIN_PX);

    return {
      cellId: cell.id,
      kind: hasResult ? "result" : "end",
      direction: "down",
      label: hasResult ? "Scroll to result" : "Scroll to end",
      targetScrollTop,
    };
  }

  return null;
}

/**
 * Finds the very long code cell currently overlapping the viewport whose top lies well above the
 * viewport, qualifying for an upward "Scroll to top" jump pill.
 */
export function findLongCellTopJump(
  cells: readonly CellScrollGeometry[],
  viewport: ViewportMetrics,
): ScrollJumpTarget | null {
  if (viewport.height <= 0) return null;

  for (const cell of cells) {
    const codeHeight = cell.codeBottom - cell.codeTop;
    if (!isLongCodeHeight(codeHeight, viewport.height)) continue;

    const scrolledPastTop = viewport.top - cell.codeTop;
    if (scrolledPastTop < MIN_SCROLLED_PAST_TOP_PX) continue;
    if (cell.cellBottom <= viewport.top) continue;

    const topEdge = cell.cellTop ?? cell.codeTop;
    const targetScrollTop = Math.max(
      0,
      viewport.scrollTop + (topEdge - viewport.top) - CELL_TOP_MARGIN_PX,
    );

    return {
      cellId: cell.id,
      kind: "top",
      direction: "up",
      label: "Scroll to top",
      targetScrollTop,
    };
  }

  return null;
}

function findActiveLongCell(
  cells: readonly CellScrollGeometry[],
  viewport: ViewportMetrics,
): ActiveLongCell | null {
  if (viewport.height <= 0) return null;

  for (const cell of cells) {
    const codeHeight = cell.codeBottom - cell.codeTop;
    if (!isLongCodeHeight(codeHeight, viewport.height)) continue;

    const scrolledPastTop = viewport.top - cell.codeTop;
    const remainingCellHeight = cell.cellBottom - viewport.top;
    if (scrolledPastTop > 0 && remainingCellHeight > 0) {
      return { id: cell.id, scrolledPastTop, remainingCellHeight };
    }
  }

  return null;
}

export function initialScrollJumpState(scrollTop: number | null = null): ScrollJumpState {
  return {
    lastScrollTop: scrollTop,
    trackedCellId: null,
    downwardScrollPx: 0,
    upwardScrollPx: 0,
    suppressedCellId: null,
    suppressedDirection: null,
    jumpingTargetScrollTop: null,
    jumpingDirection: null,
    target: null,
  };
}

/** Transitions scroll-jump state when the user clicks the floating pill. */
export function beginScrollJump(state: ScrollJumpState, target: ScrollJumpTarget): ScrollJumpState {
  return {
    ...state,
    downwardScrollPx: 0,
    upwardScrollPx: 0,
    suppressedCellId: target.cellId,
    suppressedDirection: target.direction,
    jumpingTargetScrollTop: target.targetScrollTop,
    jumpingDirection: target.direction,
    target: null,
  };
}

/** Advances scroll-jump tracking on a scroll or viewport geometry change. */
export function stepScrollJump(
  state: ScrollJumpState,
  cells: readonly CellScrollGeometry[],
  viewport: ViewportMetrics,
): ScrollJumpState {
  const { scrollTop } = viewport;
  const delta = state.lastScrollTop === null ? 0 : scrollTop - state.lastScrollTop;
  const active = findActiveLongCell(cells, viewport);
  const downCandidate = findLongCellJump(cells, viewport);
  const upCandidate = findLongCellTopJump(cells, viewport);

  let {
    trackedCellId,
    downwardScrollPx,
    upwardScrollPx,
    suppressedCellId,
    suppressedDirection,
    target,
  } = state;

  if (state.jumpingTargetScrollTop !== null && state.jumpingDirection !== null) {
    const reversed =
      (state.jumpingDirection === "down" && delta < 0) ||
      (state.jumpingDirection === "up" && delta > 0);
    if (reversed) {
      suppressedCellId = null;
      suppressedDirection = null;
    } else {
      const arrived =
        state.jumpingDirection === "down"
          ? scrollTop >= state.jumpingTargetScrollTop - JUMP_ARRIVAL_TOLERANCE_PX
          : scrollTop <= state.jumpingTargetScrollTop + JUMP_ARRIVAL_TOLERANCE_PX;
      if (active === null || arrived) {
        const keepSuppression =
          active !== null &&
          suppressedCellId === active.id &&
          ((state.jumpingDirection === "down" && downCandidate?.cellId === active.id) ||
            (state.jumpingDirection === "up" && upCandidate?.cellId === active.id));
        return {
          lastScrollTop: scrollTop,
          trackedCellId: active?.id ?? null,
          downwardScrollPx: 0,
          upwardScrollPx: 0,
          suppressedCellId: keepSuppression ? suppressedCellId : null,
          suppressedDirection: keepSuppression ? suppressedDirection : null,
          jumpingTargetScrollTop: null,
          jumpingDirection: null,
          target: null,
        };
      }
      return {
        ...state,
        lastScrollTop: scrollTop,
        target: null,
      };
    }
  }

  if (active === null) {
    return {
      lastScrollTop: scrollTop,
      trackedCellId: null,
      downwardScrollPx: 0,
      upwardScrollPx: 0,
      suppressedCellId: null,
      suppressedDirection: null,
      jumpingTargetScrollTop: null,
      jumpingDirection: null,
      target: null,
    };
  }

  if (active.id !== trackedCellId) {
    trackedCellId = active.id;
    downwardScrollPx = delta > 0 ? Math.min(delta, active.scrolledPastTop) : 0;
    upwardScrollPx = delta < 0 ? Math.min(-delta, active.remainingCellHeight) : 0;
    if (suppressedCellId !== null && suppressedCellId !== active.id) {
      suppressedCellId = null;
      suppressedDirection = null;
    }
    target = null;
  } else if (delta > 0) {
    downwardScrollPx += delta;
    upwardScrollPx = 0;
    if (suppressedCellId === active.id && suppressedDirection === "up") {
      suppressedCellId = null;
      suppressedDirection = null;
    }
    if (target?.direction === "up" && downwardScrollPx >= DIRECTION_HIDE_PX) {
      target = null;
    }
  } else if (delta < 0) {
    upwardScrollPx += -delta;
    downwardScrollPx = 0;
    if (suppressedCellId === active.id && suppressedDirection === "down") {
      suppressedCellId = null;
      suppressedDirection = null;
    }
    if (target?.direction === "down" && upwardScrollPx >= DIRECTION_HIDE_PX) {
      target = null;
    }
  }

  const downSuppressed = suppressedCellId === active.id && suppressedDirection === "down";
  const upSuppressed = suppressedCellId === active.id && suppressedDirection === "up";
  const validDown = !downSuppressed && downCandidate?.cellId === active.id ? downCandidate : null;
  const validUp = !upSuppressed && upCandidate?.cellId === active.id ? upCandidate : null;

  let nextTarget: ScrollJumpTarget | null = null;
  if (target?.cellId === active.id) {
    nextTarget = target.direction === "down" ? validDown : validUp;
  }

  if (nextTarget === null) {
    if (validDown !== null && downwardScrollPx >= DOWNWARD_SCROLL_TRIGGER_PX) {
      nextTarget = validDown;
    } else if (validUp !== null && upwardScrollPx >= UPWARD_SCROLL_TRIGGER_PX) {
      nextTarget = validUp;
    }
  }

  return {
    lastScrollTop: scrollTop,
    trackedCellId,
    downwardScrollPx,
    upwardScrollPx,
    suppressedCellId,
    suppressedDirection,
    jumpingTargetScrollTop: null,
    jumpingDirection: null,
    target: nextTarget,
  };
}

function readCellGeometries(list: HTMLElement): CellScrollGeometry[] {
  const result: CellScrollGeometry[] = [];
  for (const child of list.children) {
    if (!(child instanceof HTMLElement)) continue;
    const id = child.dataset.cell;
    if (id === undefined || id === "") continue;
    const card = child.querySelector<HTMLElement>('[data-part="card"]');
    if (card === null || "folded" in card.dataset) continue;
    const editor = card.querySelector<HTMLElement>('[data-part="editor"]');
    if (editor === null) continue;
    const editorRect = editor.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const resultEl = card.querySelector<HTMLElement>(RESULT_SELECTOR);
    const resultTop = resultEl === null ? null : resultEl.getBoundingClientRect().top;
    result.push({
      id,
      cellTop: cardRect.top,
      codeTop: editorRect.top,
      codeBottom: editorRect.bottom,
      cellBottom: cardRect.bottom,
      resultTop,
    });
  }
  return result;
}

function sameTarget(a: ScrollJumpTarget | null, b: ScrollJumpTarget | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.cellId === b.cellId &&
    a.kind === b.kind &&
    a.direction === b.direction &&
    a.label === b.label &&
    Math.round(a.targetScrollTop) === Math.round(b.targetScrollTop)
  );
}

/**
 * Tracks active downward and upward scrolling through very long code cells inside `#page` (or the
 * nearest scrollable ancestor) and exposes the current floating jump pill target plus its `jump()`.
 */
export function useScrollJump(listRef: Readonly<Ref<HTMLElement | null>>) {
  const target = ref<ScrollJumpTarget | null>(null);
  let page: HTMLElement | null = null;
  let state: ScrollJumpState = initialScrollJumpState(null);
  let frame = 0;
  let guardTimer: ReturnType<typeof setTimeout> | null = null;

  const clearGuardTimer = () => {
    if (guardTimer !== null) {
      clearTimeout(guardTimer);
      guardTimer = null;
    }
  };

  const syncTarget = (next: ScrollJumpTarget | null) => {
    if (!sameTarget(target.value, next)) target.value = next;
  };

  const finishJumpGuard = (clearSuppression: boolean) => {
    clearGuardTimer();
    if (state.jumpingTargetScrollTop === null) return;
    state = {
      ...state,
      lastScrollTop: page?.scrollTop ?? state.lastScrollTop,
      jumpingTargetScrollTop: null,
      jumpingDirection: null,
      suppressedCellId: clearSuppression ? null : state.suppressedCellId,
      suppressedDirection: clearSuppression ? null : state.suppressedDirection,
    };
  };

  const measure = () => {
    frame = 0;
    const list = listRef.value;
    if (list === null || page === null) {
      state = initialScrollJumpState(null);
      syncTarget(null);
      return;
    }
    const pageRect = page.getBoundingClientRect();
    const viewportHeight = page.clientHeight > 0 ? page.clientHeight : pageRect.height;
    const viewport: ViewportMetrics = {
      top: pageRect.top,
      height: viewportHeight,
      scrollTop: page.scrollTop,
    };
    const cells = readCellGeometries(list);
    const prevJumping = state.jumpingTargetScrollTop;
    state = stepScrollJump(state, cells, viewport);
    if (prevJumping !== null && state.jumpingTargetScrollTop === null) {
      clearGuardTimer();
    }
    syncTarget(state.target);
  };

  const scheduleMeasure = () => {
    if (frame === 0) frame = requestAnimationFrame(measure);
  };

  const detach = () => {
    if (frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    clearGuardTimer();
    if (page !== null) {
      cancelFastScroll(page);
      page.removeEventListener("scroll", scheduleMeasure);
    }
    globalThis.removeEventListener("resize", scheduleMeasure);
    page = null;
  };

  const attach = (list: HTMLElement | null) => {
    detach();
    if (list === null) {
      state = initialScrollJumpState(null);
      syncTarget(null);
      return;
    }
    page = findScrollContainer(list);
    if (page === null) {
      state = initialScrollJumpState(null);
      syncTarget(null);
      return;
    }
    state = initialScrollJumpState(page.scrollTop);
    syncTarget(null);
    page.addEventListener("scroll", scheduleMeasure, { passive: true });
    globalThis.addEventListener("resize", scheduleMeasure, { passive: true });
  };

  const jump = () => {
    const current = state.target;
    if (current === null || page === null) return;
    if (frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    clearGuardTimer();
    state = beginScrollJump({ ...state, lastScrollTop: page.scrollTop }, current);
    syncTarget(null);

    guardTimer = setTimeout(() => {
      finishJumpGuard(false);
    }, JUMP_GUARD_TIMEOUT_MS);

    fastScrollTo(page, current.targetScrollTop, {
      onComplete: () => {
        finishJumpGuard(false);
      },
      onCancel: () => {
        finishJumpGuard(true);
      },
    });
  };

  // Side effect: keep a single passive scroll listener on `#page` while the cell list is mounted.
  watch(
    listRef,
    (list) => {
      attach(list);
    },
    { immediate: true, flush: "post" },
  );

  onBeforeUnmount(() => {
    detach();
  });

  return { target, jump };
}
