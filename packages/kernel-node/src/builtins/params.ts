// The server `params` built-in: a frozen plain object of primitive run parameters (default `{}`),
// replaced cleanly before parameterized runs (`notebook.run` / `cell.run` with `params`).
import type { RunParams, RunParamValue } from "@jsnb/core";

export type ParamsBuiltin = {
  /** The current frozen `params` object exposed to server cells. */
  readonly current: () => Readonly<Record<string, RunParamValue>>;
  /** Replaces the current `params` with a fresh frozen copy of `next`. */
  readonly replace: (next: RunParams) => Readonly<Record<string, RunParamValue>>;
};

/** Builds a frozen plain object from `values` without allowing `__proto__` to mutate prototypes. */
function freezeParams(values: RunParams): Readonly<Record<string, RunParamValue>> {
  const copy: Record<string, RunParamValue> = {};
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(copy, key, {
      value,
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(copy);
}

/** Creates the server realm's `params` holder, starting as a frozen empty object `{}`. */
export function createParams(initial: RunParams = {}): ParamsBuiltin {
  let value = freezeParams(initial);
  return {
    current: () => value,
    replace: (next) => {
      value = freezeParams(next);
      return value;
    },
  };
}
