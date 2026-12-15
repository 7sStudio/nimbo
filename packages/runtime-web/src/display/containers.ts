// The cell containers: one per cell, created on first use, kept across runs.

/** Places a new container in the page; the host slots it once (ui's DomView), the default appends it to the body. */
export type Mount = (cell: string, container: HTMLElement) => void;

/** User output inherits `color-scheme` and nothing else; the rest resets to initial, but for the font family, the
 * page's own (a sans-serif where the page names none) rather than the browser's serif. Sizes stay the browser's. */
const containerStyle =
  "all: initial; display: block; color-scheme: inherit; font-family: var(--nimbo-font, system-ui, sans-serif)";

export type Containers = {
  readonly get: (cell: string) => HTMLElement | undefined;
  /** The cell's container, created and mounted synchronously on first use, so user code sees a connected node. */
  readonly ensure: (cell: string) => HTMLElement;
  /** Emptied before the cell re-runs: a Vue app mounted in it is unmounted, its children go (a swapped-in iframe too) and its attributes are
   * its own again, so a style a run set does not outlive it. */
  readonly empty: (cell: string) => void;
  /** A deleted cell's container leaves the registry and the DOM. */
  readonly remove: (cell: string) => void;
  /** The full reset: every container leaves the registry and the DOM. */
  readonly removeAll: () => void;
};

/** A mounted framework root (Vue app, React root, or custom cleanup) exposing `unmount()`. */
type Unmountable = { readonly unmount: () => void };

const isUnmountable = (value: unknown): value is Unmountable =>
  typeof value === "object" &&
  value !== null &&
  "unmount" in value &&
  typeof value.unmount === "function";

const mountKeys = ["__vue_app__", "__react_root__", "__nimbo_root__"] as const;

/**
 * Unmounts each Vue/React/custom root mounted on the container or inside it before its nodes are cleared,
 * stopping effects, hooks, and subscriptions cleanly.
 */
function unmountApps(container: HTMLElement): void {
  for (const element of [container, ...container.querySelectorAll("*")]) {
    for (const key of mountKeys) {
      const app: unknown = Reflect.get(element, key);
      if (!isUnmountable(app)) continue;
      try {
        app.unmount();
      } catch {
        // the app's own failure while unmounting; its nodes go regardless
      }
      if (key !== "__vue_app__") Reflect.deleteProperty(element, key);
    }
  }
}

export const appendToBody: Mount = (_cell, container) => {
  document.body.append(container);
};

/** The container's own attributes, and nothing else; the attribute, not style.cssText, which Chromium would expand. */
function ownAttributes(container: HTMLElement, cell: string): void {
  for (const name of container.getAttributeNames()) container.removeAttribute(name);
  container.setAttribute("data-jsnb-cell", cell);
  container.setAttribute("style", containerStyle);
}

type TrackedListener = {
  readonly type: string;
  readonly listener: EventListenerOrEventListenerObject;
  readonly capture: boolean;
};

const captureOf = (options: AddEventListenerOptions | boolean | undefined): boolean =>
  typeof options === "boolean" ? options : options?.capture === true;

/** Intercepts addEventListener/removeEventListener on `container` so re-runs and resets never leak listeners. */
function trackContainerListeners(container: HTMLElement): () => void {
  const tracked: TrackedListener[] = [];
  const nativeAdd = container.addEventListener.bind(container);
  const nativeRemove = container.removeEventListener.bind(container);
  Object.defineProperties(container, {
    addEventListener: {
      configurable: true,
      value: (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: AddEventListenerOptions | boolean,
      ) => {
        if (listener === null) return;
        nativeAdd(type, listener, options);
        const capture = captureOf(options);
        if (
          !tracked.some(
            (entry) =>
              entry.type === type && entry.listener === listener && entry.capture === capture,
          )
        ) {
          tracked.push({ type, listener, capture });
        }
      },
    },
    removeEventListener: {
      configurable: true,
      value: (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: EventListenerOptions | boolean,
      ) => {
        if (listener === null) return;
        nativeRemove(type, listener, options);
        const capture = captureOf(options);
        const index = tracked.findIndex(
          (entry) =>
            entry.type === type && entry.listener === listener && entry.capture === capture,
        );
        if (index !== -1) tracked.splice(index, 1);
      },
    },
  });
  return () => {
    for (const { type, listener, capture } of tracked.splice(0)) {
      nativeRemove(type, listener, capture);
    }
    for (const key in container) {
      if (key.startsWith("on") && Reflect.get(container, key) !== null) {
        Reflect.set(container, key, null);
      }
    }
  };
}

export function createContainers(mount: Mount): Containers {
  const byCell = new Map<
    string,
    { readonly element: HTMLElement; readonly clearListeners: () => void }
  >();
  const create = (cell: string): HTMLElement => {
    const container = document.createElement("div");
    ownAttributes(container, cell);
    const clearListeners = trackContainerListeners(container);
    byCell.set(cell, { element: container, clearListeners });
    mount(cell, container);
    return container;
  };
  return {
    get: (cell) => byCell.get(cell)?.element,
    ensure: (cell) => byCell.get(cell)?.element ?? create(cell),
    empty: (cell) => {
      const entry = byCell.get(cell);
      if (!entry) return;
      entry.clearListeners();
      unmountApps(entry.element);
      entry.element.replaceChildren();
      ownAttributes(entry.element, cell);
    },
    remove: (cell) => {
      const entry = byCell.get(cell);
      if (!entry) return;
      entry.clearListeners();
      unmountApps(entry.element);
      entry.element.remove();
      byCell.delete(cell);
    },
    removeAll: () => {
      for (const entry of byCell.values()) {
        entry.clearListeners();
        unmountApps(entry.element);
        entry.element.remove();
      }
      byCell.clear();
    },
  };
}
