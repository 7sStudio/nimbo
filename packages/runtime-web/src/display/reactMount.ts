// Auto-mounts returned React elements (via workspace `react-dom/client`) or detached DOM Elements into a cell container.

const reactLegacy = Symbol.for("react.element");
const reactModern = Symbol.for("react.transitional.element");

/** True when `value` looks like a React element (`$$typeof` matches React 18 or React 19+). */
export function isReactElement(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const tag: unknown = Reflect.get(value, "$$typeof");
  return tag === reactLegacy || tag === reactModern;
}

type ReactRoot = {
  render: (element: unknown) => void;
  unmount: () => void;
};

type CreateRoot = (container: Element) => ReactRoot;

function isReactRoot(value: unknown): value is ReactRoot {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "render") === "function" &&
    typeof Reflect.get(value, "unmount") === "function"
  );
}

function readCreateRoot(mod: unknown): CreateRoot | undefined {
  if (mod === null || typeof mod !== "object") return undefined;
  const candidate = (obj: object): CreateRoot | undefined => {
    const fn: unknown = Reflect.get(obj, "createRoot");
    if (typeof fn !== "function") return undefined;
    return (container: Element) => {
      const root: unknown = Reflect.apply(fn, obj, [container]);
      if (!isReactRoot(root))
        throw new Error("react-dom/client createRoot did not return a React root.");
      return root;
    };
  };
  const direct = candidate(mod);
  if (direct !== undefined) return direct;
  const def: unknown = Reflect.get(mod, "default");
  return def !== null && typeof def === "object" ? candidate(def) : undefined;
}

/** Mounts a React element into `target` using `react-dom/client` and registers unmount via `addDisposer`. */
export async function mountReactElement(
  element: unknown,
  target: HTMLElement,
  importModule: (specifier: string) => Promise<unknown>,
  addDisposer: (cleanup: () => void) => void,
): Promise<void> {
  const mod = await importModule("react-dom/client");
  const createRoot = readCreateRoot(mod);
  if (createRoot === undefined) {
    throw new Error(
      "react-dom/client does not export createRoot; install react and react-dom to render React elements.",
    );
  }
  const root = createRoot(target);
  root.render(element);
  addDisposer(() => {
    root.unmount();
  });
}

/** True when `value` is a detached browser Element or DocumentFragment suitable for auto-mounting. */
export function isMountableDom(value: unknown): value is Element | DocumentFragment {
  if (typeof Element !== "undefined" && value instanceof Element) return !value.isConnected;
  if (typeof DocumentFragment !== "undefined" && value instanceof DocumentFragment) return true;
  return false;
}
