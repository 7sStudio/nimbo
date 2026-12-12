// Floating jump-pill geometry and scroll tracking for very long code cells: detects when the user
// is actively scrolling down inside a tall code block whose result (or end) lies well below the
// viewport, suppresses re-triggering while a click-initiated smooth scroll animates, and re-arms
// once the user leaves the cell or scrolls back up.
import type { Ref } from "vue";
import { onBeforeUnmount, ref, watch } from "vue";

/** Minimum code region height (px) to qualify as a very long code cell. */
export const MIN_LONG_CODE_PX = 480;

/** Minimum fraction of viewport height a code region must cover to qualify as very long. */
export const MIN_LONG_VIEWPORT_RATIO = 0.85;

/** Minimum px scrolled past the top of a long cell's code region before showing the pill. */
export const MIN_SCROLLED_PAST_TOP_PX = 140;

/** Minimum px remaining below the viewport bottom to the result top or cell bottom. */
export const MIN_REMAINING_BELOW_PX = 140;

/** Accumulated downward scroll distance (px) inside a long cell required to trigger the pill. */
export const DOWNWARD_SCROLL_TRIGGER_PX = 120;

/** Accumulated upward scroll distance (px) while visible before hiding the pill. */
const UPWARD_SCROLL_HIDE_PX = 80;

/** Top breathing room (px) above the result block when jumping to a cell's result. */
export const RESULT_TOP_MARGIN_PX = 16;

/** Bottom breathing room (px) below the cell card when jumping to a cell's end. */
export const END_BOTTOM_MARGIN_PX = 48;

/** Pixel tolerance when checking whether a smooth jump scroll has arrived at its target. */
const JUMP_ARRIVAL_TOLERANCE_PX = 4;

/** Safety timeout (ms) for clearing the smooth-scroll jump guard if scroll settles early. */
const JUMP_GUARD_TIMEOUT_MS = 900;

const RESULT_SELECTOR =
  '[data-part="outputs"], [data-part="run-error"], [data-part="result"], [data-testid="run-error"], .jsnb-ov';

export type ViewportMetrics = {
  readonly top: number;
  readonly height: number;
  readonly scrollTop: number;
};

export type CellScrollGeometry = {
  readonly id: string;
  readonly codeTop: number;
  readonly codeBottom: number;
  readonly cellBottom: number;
  readonly resultTop: number | null;
};

type ScrollJumpKind = "result" | "end";

export type ScrollJumpTarget = {
  readonly cellId: string;
  readonly kind: ScrollJumpKind;
  readonly label: "Scroll to result" | "Scroll to end";
  readonly targetScrollTop: number;
};

export type ScrollJumpState = {
  readonly lastScrollTop: number | null;
  readonly trackedCellId: string | null;
  readonly downwardScrollPx: number;
  readonly upwardScrollPx: number;
  readonly suppressedCellId: string | null;
  readonly jumpingTargetScrollTop: number | null;
  readonly target: ScrollJumpTarget | null;
};

type SpanningLongCell = {
  readonly id: string;
  readonly scrolledPastTop: number;
};

function isLongCodeHeight(codeHeight: number, viewportHeight: number): boolean {
  if (viewportHeight <= 0 || !Number.isFinite(codeHeight) || !Number.isFinite(viewportHeight)) {
    return false;
  }
  return codeHeight >= Math.max(MIN_LONG_CODE_PX, viewportHeight * MIN_LONG_VIEWPORT_RATIO);
}

/**
 * Finds the very long code cell currently spanning the viewport that qualifies for a jump pill,
 * or null when no cell meets the tall-code, scrolled-in, and remaining-below thresholds.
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
      label: hasResult ? "Scroll to result" : "Scroll to end",
      targetScrollTop,
    };
  }

  return null;
}

function findSpanningLongCell(
  cells: readonly CellScrollGeometry[],
  viewport: ViewportMetrics,
): SpanningLongCell | null {
  if (viewport.height <= 0) return null;
  const viewportBottom = viewport.top + viewport.height;

  for (const cell of cells) {
    const codeHeight = cell.codeBottom - cell.codeTop;
    if (!isLongCodeHeight(codeHeight, viewport.height)) continue;

    const scrolledPastTop = viewport.top - cell.codeTop;
    const targetEdge = cell.resultTop ?? cell.cellBottom;
    const remainingBelow = targetEdge - viewportBottom;
    if (scrolledPastTop > 0 && remainingBelow > 0) {
      return { id: cell.id, scrolledPastTop };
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
    jumpingTargetScrollTop: null,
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
    jumpingTargetScrollTop: target.targetScrollTop,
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
  const spanning = findSpanningLongCell(cells, viewport);
  const candidate = findLongCellJump(cells, viewport);

  let { trackedCellId, downwardScrollPx, upwardScrollPx, suppressedCellId, target } = state;

  if (state.jumpingTargetScrollTop !== null) {
    if (delta < 0) {
      suppressedCellId = null;
    } else if (
      spanning === null ||
      scrollTop >= state.jumpingTargetScrollTop - JUMP_ARRIVAL_TOLERANCE_PX
    ) {
      const nextSuppressed =
        spanning === null || (suppressedCellId !== null && spanning.id !== suppressedCellId)
          ? null
          : suppressedCellId;
      return {
        lastScrollTop: scrollTop,
        trackedCellId: spanning?.id ?? null,
        downwardScrollPx: 0,
        upwardScrollPx: 0,
        suppressedCellId: nextSuppressed,
        jumpingTargetScrollTop: null,
        target: null,
      };
    } else {
      return {
        ...state,
        lastScrollTop: scrollTop,
        target: null,
      };
    }
  }

  if (spanning === null) {
    return {
      lastScrollTop: scrollTop,
      trackedCellId: null,
      downwardScrollPx: 0,
      upwardScrollPx: 0,
      suppressedCellId: null,
      jumpingTargetScrollTop: null,
      target: null,
    };
  }

  if (spanning.id !== trackedCellId) {
    trackedCellId = spanning.id;
    downwardScrollPx = delta > 0 ? Math.min(delta, spanning.scrolledPastTop) : 0;
    upwardScrollPx = 0;
    if (suppressedCellId !== null && suppressedCellId !== spanning.id) {
      suppressedCellId = null;
    }
    target = null;
  } else if (delta > 0) {
    downwardScrollPx += delta;
    upwardScrollPx = 0;
  } else if (delta < 0) {
    downwardScrollPx = 0;
    if (suppressedCellId === spanning.id) {
      suppressedCellId = null;
    }
    if (target !== null) {
      upwardScrollPx += -delta;
      if (upwardScrollPx >= UPWARD_SCROLL_HIDE_PX) {
        target = null;
        upwardScrollPx = 0;
      }
    }
  }

  if (suppressedCellId === spanning.id) {
    return {
      lastScrollTop: scrollTop,
      trackedCellId,
      downwardScrollPx: 0,
      upwardScrollPx: 0,
      suppressedCellId,
      jumpingTargetScrollTop: null,
      target: null,
    };
  }

  if (candidate?.cellId !== spanning.id) {
    return {
      lastScrollTop: scrollTop,
      trackedCellId,
      downwardScrollPx,
      upwardScrollPx: 0,
      suppressedCellId,
      jumpingTargetScrollTop: null,
      target: null,
    };
  }

  const shouldShow =
    target?.cellId === candidate.cellId || downwardScrollPx >= DOWNWARD_SCROLL_TRIGGER_PX;

  return {
    lastScrollTop: scrollTop,
    trackedCellId,
    downwardScrollPx,
    upwardScrollPx,
    suppressedCellId,
    jumpingTargetScrollTop: null,
    target: shouldShow ? candidate : null,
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
      codeTop: editorRect.top,
      codeBottom: editorRect.bottom,
      cellBottom: cardRect.bottom,
      resultTop,
    });
  }
  return result;
}

function findScrollContainer(list: HTMLElement): HTMLElement | null {
  const closestPage = list.closest<HTMLElement>("#page");
  if (closestPage !== null) return closestPage;
  let current = list.parentElement;
  while (current !== null) {
    const overflowY = globalThis.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return current;
    current = current.parentElement;
  }
  return document.getElementById("page");
}

function sameTarget(a: ScrollJumpTarget | null, b: ScrollJumpTarget | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.cellId === b.cellId &&
    a.kind === b.kind &&
    a.label === b.label &&
    Math.round(a.targetScrollTop) === Math.round(b.targetScrollTop)
  );
}

/**
 * Tracks active downward scrolling through very long code cells inside `#page` (or the nearest
 * scrollable ancestor) and exposes the current floating jump pill target plus its `jump()` action.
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
    page?.removeEventListener("scroll", scheduleMeasure);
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
      guardTimer = null;
      if (state.jumpingTargetScrollTop !== null) {
        state = { ...state, jumpingTargetScrollTop: null };
      }
    }, JUMP_GUARD_TIMEOUT_MS);

    const reduced =
      typeof globalThis.matchMedia === "function" &&
      globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof page.scrollTo === "function") {
      page.scrollTo({
        top: current.targetScrollTop,
        behavior: reduced ? "auto" : "smooth",
      });
    } else {
      page.scrollTop = current.targetScrollTop;
    }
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
