// Fast ease-out programmatic scrolling shared across notebook jumps, cell reveals, and diff stepping.
// Avoids slow constant-speed native smooth scrolling, respects prefers-reduced-motion, and cancels
// immediately on manual user input or re-entry so animations never fight the user.

/** Total animation duration (ms) regardless of travel distance. */
export const FAST_SCROLL_DURATION_MS = 160;

/** Distances at or below this threshold (px) jump immediately without animating. */
export const FAST_SCROLL_INSTANT_PX = 4;

export type FastScrollOptions = {
  readonly durationMs?: number;
  readonly instant?: boolean;
  readonly onComplete?: () => void;
  readonly onCancel?: () => void;
};

export type FastScrollIntoViewOptions = FastScrollOptions & {
  readonly scroller?: HTMLElement | null;
  readonly block?: "start" | "nearest" | "center";
  readonly marginTop?: number;
  readonly marginBottom?: number;
};

const activeScrolls = new WeakMap<HTMLElement, () => void>();

/** Quartic ease-out curve: launches rapidly (68% by t=0.25, 94% by t=0.5) and settles smoothly. */
export function easeOutQuart(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 4;
}

function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Finds the nearest vertical scroll container for `element`, preferring `#page` or an overflow ancestor. */
export function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement;
  while (current !== null) {
    if (current.id === "page") return current;
    const overflowY = globalThis.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return current;
    current = current.parentElement;
  }
  const page = document.getElementById("page");
  if (page?.contains(element) === true) return page;
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

/** Cancels any in-flight `fastScrollTo` animation on `scroller`. */
export function cancelFastScroll(scroller: HTMLElement): void {
  const stop = activeScrolls.get(scroller);
  if (stop !== undefined) stop();
}

/**
 * Scrolls `scroller` to `targetTop` using a fast quartic ease-out curve over a fixed short duration
 * (default 160ms). Jumps immediately when `prefers-reduced-motion: reduce` is active, when `instant`
 * is true, or when already within `FAST_SCROLL_INSTANT_PX`. Cancels immediately on manual `wheel`,
 * `touchstart`, `pointerdown`, or a subsequent scroll call on the same container.
 */
export function fastScrollTo(
  scroller: HTMLElement,
  targetTop: number,
  options: FastScrollOptions = {},
): () => void {
  cancelFastScroll(scroller);

  const raw = Number.isFinite(targetTop) ? Math.max(0, targetTop) : scroller.scrollTop;
  const maxScroll =
    scroller.scrollHeight > scroller.clientHeight
      ? scroller.scrollHeight - scroller.clientHeight
      : Number.POSITIVE_INFINITY;
  const to = Math.min(raw, maxScroll);
  const from = scroller.scrollTop;
  const distance = to - from;
  const durationMs = options.durationMs ?? FAST_SCROLL_DURATION_MS;

  if (
    options.instant === true ||
    durationMs <= 0 ||
    prefersReducedMotion() ||
    Math.abs(distance) <= FAST_SCROLL_INSTANT_PX
  ) {
    scroller.scrollTop = to;
    options.onComplete?.();
    return () => undefined;
  }

  let frame = 0;
  let finished = false;

  const cleanup = () => {
    if (frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    scroller.removeEventListener("wheel", cancel);
    scroller.removeEventListener("touchstart", cancel);
    scroller.removeEventListener("pointerdown", cancel, { capture: true });
    if (activeScrolls.get(scroller) === cancel) activeScrolls.delete(scroller);
  };

  const cancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
    options.onCancel?.();
  };

  activeScrolls.set(scroller, cancel);
  scroller.addEventListener("wheel", cancel, { passive: true });
  scroller.addEventListener("touchstart", cancel, { passive: true });
  scroller.addEventListener("pointerdown", cancel, { capture: true, passive: true });

  const start = performance.now();
  const step = (now: number) => {
    if (finished) return;
    const elapsed = Math.max(0, now - start);
    const t = Math.min(1, elapsed / durationMs);
    scroller.scrollTop = from + distance * easeOutQuart(t);
    if (t < 1) {
      frame = requestAnimationFrame(step);
    } else {
      finished = true;
      cleanup();
      options.onComplete?.();
    }
  };
  frame = requestAnimationFrame(step);
  return cancel;
}

/**
 * Scrolls `element` into view inside its scroll container using `fastScrollTo`, respecting
 * `scroll-padding-block-start` and optional vertical margins.
 */
export function fastScrollIntoView(
  element: HTMLElement,
  options: FastScrollIntoViewOptions = {},
): () => void {
  const scroller = options.scroller ?? findScrollContainer(element);
  if (scroller === null) {
    element.scrollIntoView({ block: options.block ?? "nearest", behavior: "auto" });
    options.onComplete?.();
    return () => undefined;
  }

  const block = options.block ?? "nearest";
  const marginTop = options.marginTop ?? 0;
  const marginBottom = options.marginBottom ?? 0;
  const scrollerRect = scroller.getBoundingClientRect();
  const elRect = element.getBoundingClientRect();
  const cover =
    Number.parseFloat(globalThis.getComputedStyle(scroller).scrollPaddingBlockStart) || 0;
  const viewHeight = scroller.clientHeight > 0 ? scroller.clientHeight : scrollerRect.height;
  const viewTop = scrollerRect.top + cover + marginTop;
  const viewBottom = scrollerRect.top + viewHeight - marginBottom;

  let delta = 0;
  if (block === "start") {
    delta = elRect.top - viewTop;
  } else if (block === "center") {
    const viewCenter = (viewTop + viewBottom) / 2;
    const elCenter = (elRect.top + elRect.bottom) / 2;
    delta = elCenter - viewCenter;
  } else {
    const elHeight = elRect.bottom - elRect.top;
    const usableHeight = viewBottom - viewTop;
    if (elHeight > usableHeight || elRect.top < viewTop) {
      delta = elRect.top - viewTop;
    } else if (elRect.bottom > viewBottom) {
      delta = elRect.bottom - viewBottom;
    }
  }

  if (Math.abs(delta) < 1) {
    options.onComplete?.();
    return () => undefined;
  }

  return fastScrollTo(scroller, scroller.scrollTop + delta, options);
}
