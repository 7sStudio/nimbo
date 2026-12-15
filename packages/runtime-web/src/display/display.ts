// The client `display` builtin of a run: container, HTML, iframe, charts, and reactive controls.
import type { ChartOptions } from "./chart.js";
import { createChart } from "./chart.js";
import type {
  CheckboxOptions,
  Control,
  InputOptions,
  SelectOptions,
  SliderOptions,
} from "./controls.js";
import { createCheckbox, createInput, createSelect, createSlider } from "./controls.js";
import { createFrame } from "./iframe.js";
import { createMermaid } from "./mermaid.js";

export type DisplayHooks = {
  readonly onControlChange?: (immediate: boolean) => void;
  readonly guardCallback?: <T>(callback: (value: T) => void) => (value: T) => void;
  readonly onError?: (error: unknown) => void;
  readonly mountReact?: (element: unknown, target: HTMLElement) => Promise<void>;
  readonly trackRender?: (promise: Promise<unknown>) => void;
  readonly isStale?: () => boolean;
};

export type Display = {
  /** The cell's container: the same element on every call, within the run and across runs. */
  readonly div: () => HTMLElement;
  /** Sets the container's content. */
  readonly html: (html: unknown) => undefined;
  /** Replaces the container's children with a sandboxed iframe and returns it; the container stays the slot. */
  readonly iframe: (options?: unknown) => HTMLIFrameElement;
  /** Appends a responsive SVG bar, line, area, scatter, or pie chart to the cell container. */
  readonly chart: (data: readonly unknown[], options?: ChartOptions) => SVGSVGElement;
  /** Appends a reactive numeric range slider control. */
  readonly slider: (options?: SliderOptions) => Control<number>;
  /** Appends a reactive text/number/date input control. */
  readonly input: (options?: InputOptions) => Control<string>;
  /** Appends a reactive dropdown select control. */
  readonly select: (options: SelectOptions) => Control<string>;
  /** Appends a reactive checkbox control. */
  readonly checkbox: (options?: CheckboxOptions) => Control<boolean>;
  /** Renders a Mermaid diagram as a themed SVG via Pele. */
  readonly mermaid: (source: string) => HTMLElement;
  /** Mounts a React element into the cell container and unmounts it cleanly on re-run. */
  readonly react: (element: unknown) => Promise<HTMLElement>;
};

/** `container` returns the cell's container and marks it used by the run, so the run reports a `dom` output. */
export function createDisplay(container: () => HTMLElement, hooks: DisplayHooks = {}): Display {
  const controlHooks = {
    ...(hooks.onControlChange === undefined ? {} : { onReactive: hooks.onControlChange }),
    ...(hooks.guardCallback === undefined ? {} : { guardCallback: hooks.guardCallback }),
    ...(hooks.onError === undefined ? {} : { onError: hooks.onError }),
  };
  const mermaidHooks = {
    ...(hooks.trackRender === undefined ? {} : { trackRender: hooks.trackRender }),
    ...(hooks.isStale === undefined ? {} : { isStale: hooks.isStale }),
  };
  return {
    div: () => container(),
    html: (html) => {
      container().innerHTML = String(html);
      return undefined;
    },
    iframe: (options) => {
      const frame = createFrame(options);
      container().replaceChildren(frame);
      return frame;
    },
    chart: (data, options) => {
      const svg = createChart(data, options);
      container().append(svg);
      return svg;
    },
    slider: (options) => createSlider(container(), options, controlHooks),
    input: (options) => createInput(container(), options, controlHooks),
    select: (options) => createSelect(container(), options, controlHooks),
    checkbox: (options) => createCheckbox(container(), options, controlHooks),
    mermaid: (source) => createMermaid(container(), source, mermaidHooks),
    react: (element) => {
      const slot = document.createElement("div");
      container().append(slot);
      const mounted = (
        hooks.mountReact !== undefined ? hooks.mountReact(element, slot) : Promise.resolve()
      ).then(() => slot);
      hooks.trackRender?.(mounted);
      return mounted;
    },
  };
}
