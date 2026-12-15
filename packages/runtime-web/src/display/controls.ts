// Lightweight reactive UI controls for client cells: slider, input, select, and checkbox.
// Each control renders cleanly inside the cell container and exposes `.value` + `.onChange(fn)`.

export type Control<T> = {
  readonly value: T;
  readonly element: HTMLElement;
  readonly onChange: (listener: (value: T) => void) => () => void;
  readonly valueOf: () => T;
};

export type SliderOptions = {
  readonly label?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly value?: number;
  readonly reactive?: boolean;
  readonly onChange?: (value: number) => void;
};

export type InputOptions = {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly type?: "text" | "number" | "search" | "email" | "url" | "date";
  readonly reactive?: boolean;
  readonly onChange?: (value: string) => void;
};

export type SelectOptions = {
  readonly label?: string;
  readonly options: readonly string[];
  readonly value?: string;
  readonly reactive?: boolean;
  readonly onChange?: (value: string) => void;
};

export type CheckboxOptions = {
  readonly label?: string;
  readonly checked?: boolean;
  readonly reactive?: boolean;
  readonly onChange?: (value: boolean) => void;
};

const rowStyle =
  "display:inline-flex;align-items:center;gap:0.5rem;margin:0.25rem 0.5rem 0.25rem 0;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:0.875rem;color:var(--nimbo-fg,inherit);";

const fieldStyle =
  "font:inherit;padding:0.25rem 0.5rem;border-radius:0.25rem;border:1px solid var(--nimbo-border,#999);background:var(--nimbo-code,transparent);color:inherit;color-scheme:inherit;";

const optionStyle = "background:var(--nimbo-code,canvas);color:var(--nimbo-fg,canvastext);";

export type ControlHooks = {
  readonly onReactive?: (immediate: boolean) => void;
  readonly guardCallback?: <T>(callback: (value: T) => void) => (value: T) => void;
  readonly onError?: (error: unknown) => void;
};

function invokeListener<T>(listener: (value: T) => unknown, value: T): unknown {
  return listener(value);
}

function makeControl<T>(
  element: HTMLElement,
  initial: T,
  initialListener?: (value: T) => void,
  hooks: ControlHooks = {},
): { readonly control: Control<T>; readonly emit: (next: T) => void } {
  let current = initial;
  const listeners = new Set<(value: T) => void>();
  const wrap = (listener: (value: T) => void): ((value: T) => void) => {
    if (hooks.guardCallback !== undefined) return hooks.guardCallback(listener);
    return (value: T) => {
      try {
        const result = invokeListener(listener, value);
        if (
          typeof result === "object" &&
          result !== null &&
          typeof Reflect.get(result, "then") === "function"
        ) {
          void Promise.resolve(result).catch((error: unknown) => {
            hooks.onError?.(error);
          });
        }
      } catch (error) {
        hooks.onError?.(error);
      }
    };
  };
  if (initialListener !== undefined) listeners.add(wrap(initialListener));
  const control: Control<T> = {
    get value() {
      return current;
    },
    element,
    onChange: (listener) => {
      const wrapped = wrap(listener);
      listeners.add(wrapped);
      return () => {
        listeners.delete(wrapped);
      };
    },
    valueOf: () => current,
  };
  const emit = (next: T): void => {
    current = next;
    for (const listener of listeners) listener(next);
  };
  return { control, emit };
}

function wrapLabel(text: string | undefined, children: readonly Node[]): HTMLLabelElement {
  const wrapper = document.createElement("label");
  wrapper.setAttribute("style", rowStyle);
  if (text !== undefined && text !== "") {
    const caption = document.createElement("span");
    caption.textContent = text;
    wrapper.append(caption);
  }
  wrapper.append(...children);
  return wrapper;
}

export function createSlider(
  container: HTMLElement,
  options: SliderOptions = {},
  hooks: ControlHooks = {},
): Control<number> {
  const min = options.min ?? 0;
  const max = options.max ?? 100;
  const step = options.step ?? 1;
  const initial = options.value ?? min;
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(initial);
  const readout = document.createElement("output");
  readout.textContent = String(initial);
  readout.setAttribute("style", "font-variant-numeric:tabular-nums;min-width:2.5ch;");
  const wrapper = wrapLabel(options.label, [input, readout]);
  const { control, emit } = makeControl(wrapper, initial, options.onChange, hooks);
  input.addEventListener("input", () => {
    const next = Number(input.value);
    readout.textContent = String(next);
    emit(next);
    if (options.reactive !== false) hooks.onReactive?.(false);
  });
  container.append(wrapper);
  return control;
}

export function createInput(
  container: HTMLElement,
  options: InputOptions = {},
  hooks: ControlHooks = {},
): Control<string> {
  const initial = options.value ?? "";
  const input = document.createElement("input");
  input.type = options.type ?? "text";
  input.value = initial;
  if (options.placeholder !== undefined) input.placeholder = options.placeholder;
  input.setAttribute("style", fieldStyle);
  const wrapper = wrapLabel(options.label, [input]);
  const { control, emit } = makeControl(wrapper, initial, options.onChange, hooks);
  input.addEventListener("input", () => {
    emit(input.value);
    if (options.reactive !== false) hooks.onReactive?.(false);
  });
  container.append(wrapper);
  return control;
}

export function createSelect(
  container: HTMLElement,
  options: SelectOptions,
  hooks: ControlHooks = {},
): Control<string> {
  const initial = options.value ?? options.options[0] ?? "";
  const select = document.createElement("select");
  select.setAttribute("style", fieldStyle);
  for (const item of options.options) {
    const opt = document.createElement("option");
    opt.value = item;
    opt.textContent = item;
    opt.setAttribute("style", optionStyle);
    if (item === initial) opt.selected = true;
    select.append(opt);
  }
  const wrapper = wrapLabel(options.label, [select]);
  const { control, emit } = makeControl(wrapper, initial, options.onChange, hooks);
  select.addEventListener("change", () => {
    emit(select.value);
    if (options.reactive !== false) hooks.onReactive?.(true);
  });
  container.append(wrapper);
  return control;
}

export function createCheckbox(
  container: HTMLElement,
  options: CheckboxOptions = {},
  hooks: ControlHooks = {},
): Control<boolean> {
  const initial = options.checked ?? false;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = initial;
  const caption = document.createElement("span");
  caption.textContent = options.label ?? "";
  const wrapper = document.createElement("label");
  wrapper.setAttribute("style", rowStyle);
  wrapper.append(input, ...(options.label ? [caption] : []));
  const { control, emit } = makeControl(wrapper, initial, options.onChange, hooks);
  input.addEventListener("change", () => {
    emit(input.checked);
    if (options.reactive !== false) hooks.onReactive?.(true);
  });
  container.append(wrapper);
  return control;
}
