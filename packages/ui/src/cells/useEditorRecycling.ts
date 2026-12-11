// Off-screen CodeMirror recycling: keeps an IntersectionObserver on each cell's editor host so CodeMirror mounts
// ahead of scrolling into view and unmounts cleanly once far off-screen. Before destroying a view, its rendered block
// size is cached in rem so the placeholder keeps the exact scroll height.
import type { Ref } from "vue";
import { ref } from "vue";

import { remPx } from "../composables/useResize";

/** Generous vertical band around the viewport so fast scrolling never flashes blank placeholders. */
export const RECYCLE_ROOT_MARGIN = "1200px 0px";

export type RecycleGuard = {
  readonly mounted: boolean;
  readonly editing: boolean;
  readonly focused: boolean;
  readonly pending: boolean;
  readonly docText: string;
  readonly source: string;
};

/** True only when an off-screen view holds no active edit session, focus, unsent draft, or divergent text. */
export function canRecycleEditor(state: RecycleGuard): boolean {
  return (
    state.mounted &&
    !state.editing &&
    !state.focused &&
    !state.pending &&
    state.docText === state.source
  );
}

/** Measures `element`'s rendered block size in `rem`, or null when unmeasured or zero-height. */
export function measureHeightRem(
  element: Element | null,
  pxPerRem: number = remPx(),
): number | null {
  if (element === null || !Number.isFinite(pxPerRem) || pxPerRem <= 0) return null;
  const { height } = element.getBoundingClientRect();
  if (!Number.isFinite(height) || height <= 0) return null;
  return height / pxPerRem;
}

/** Inline `minBlockSize` in `rem` while a recycled editor shows its placeholder, preventing scroll-bar jumps. */
export function placeholderMinBlockSize(
  mounted: boolean,
  cachedHeightRem: number | null,
): { readonly minBlockSize: string } | undefined {
  if (mounted || cachedHeightRem === null) return undefined;
  return { minBlockSize: `${String(cachedHeightRem)}rem` };
}

type EditorRecyclingOptions = {
  readonly host: Readonly<Ref<HTMLElement | null>>;
  readonly editing: () => boolean;
  readonly guard: () => RecycleGuard;
  readonly mount: () => void;
  readonly unmount: () => void;
};

export function useEditorRecycling(options: EditorRecyclingOptions) {
  const cachedHeightRem = ref<number | null>(null);
  let observer: IntersectionObserver | undefined;
  let intersecting: boolean | null = null;

  function tryRecycle(): boolean {
    if (intersecting !== false) return false;
    if (!canRecycleEditor(options.guard())) return false;
    const measured = measureHeightRem(options.host.value);
    if (measured !== null) cachedHeightRem.value = measured;
    options.unmount();
    return true;
  }

  function observe(): void {
    const element = options.host.value;
    if (element === null) return;
    if (typeof IntersectionObserver === "undefined") {
      options.mount();
      return;
    }
    observer?.disconnect();
    observer = new IntersectionObserver(
      (entries) => {
        const latest = entries.at(-1);
        if (latest === undefined) return;
        intersecting = latest.isIntersecting;
        if (latest.isIntersecting) options.mount();
        else tryRecycle();
      },
      { rootMargin: RECYCLE_ROOT_MARGIN },
    );
    observer.observe(element);
    if (options.editing()) options.mount();
  }

  function clearCachedHeight(): void {
    cachedHeightRem.value = null;
  }

  function disconnect(): void {
    observer?.disconnect();
    observer = undefined;
    intersecting = null;
  }

  return {
    cachedHeightRem,
    observe,
    tryRecycle,
    clearCachedHeight,
    disconnect,
  };
}
