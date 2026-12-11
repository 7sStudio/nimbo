<!-- Interactive Apache ECharts view with lazy dynamic loading, ResizeObserver, theme reactivity,
and an optional slim control bar (Chart type, X-axis, Y-axis, Stacked) for 1-click "Chart This" on tables. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { ChartPayload, ChartTheme, ChartType } from "../model/chartSpec.js";
import {
  buildEChartsOption,
  chartTypes,
  defaultChartTheme,
  renderChartSvg,
  resolveChartSpec,
} from "../model/chartSpec.js";
import type { MountedChart } from "./echartsEngine.js";

const props = defineProps<{
  readonly payload: ChartPayload;
  /** Shows the slim interactive control bar (Chart type, X, Y, Stacked) above the chart. */
  readonly interactive?: boolean;
}>();

const typeLabels: Readonly<Record<ChartType, string>> = {
  bar: "Bar",
  line: "Line",
  area: "Area",
  scatter: "Scatter",
  pie: "Pie",
};

const allNumericValue = "__all_numeric__";

const baseSpec = computed(() => resolveChartSpec(props.payload));

const pickedType = ref<ChartType | undefined>(undefined);
const pickedX = ref<string | undefined>(undefined);
const pickedY = ref<string | readonly string[] | undefined>(undefined);
const pickedStacked = ref<boolean | undefined>(undefined);

// Reset user overrides when the underlying payload columns change.
watch(
  () => baseSpec.value.columns.map((c) => c.name).join("\0"),
  () => {
    pickedType.value = undefined;
    pickedX.value = undefined;
    pickedY.value = undefined;
    pickedStacked.value = undefined;
  },
);

const effectiveSpec = computed(() => {
  if (!props.interactive) return baseSpec.value;
  const base = baseSpec.value;
  return resolveChartSpec({
    ...props.payload,
    type: pickedType.value ?? base.type,
    x: pickedX.value ?? base.x,
    y: pickedY.value ?? base.y,
    stacked: pickedStacked.value ?? base.stacked,
  });
});

const selectedYValue = computed((): string => {
  const y = effectiveSpec.value.y;
  if (y.length > 1) return allNumericValue;
  return y[0] ?? allNumericValue;
});

const canStack = computed(
  () =>
    effectiveSpec.value.y.length > 1 &&
    (effectiveSpec.value.type === "bar" ||
      effectiveSpec.value.type === "area" ||
      effectiveSpec.value.type === "line"),
);

const rootEl = ref<HTMLElement | null>(null);
const canvasHost = ref<HTMLElement | null>(null);
const fallbackHost = ref<HTMLElement | null>(null);
const themeTick = ref(0);
const usingFallback = ref(false);
const chartMounted = ref(false);

/** Resolves a CSS color expression (including light-dark() and color-mix()) to a canvas-safe color string. */
function resolveCssColor(
  host: HTMLElement,
  probe: HTMLSpanElement,
  expr: string,
  fallback: string,
): string {
  probe.style.color = "";
  probe.style.color = expr;
  const computedColor = getComputedStyle(probe).color;
  if (computedColor === "" || computedColor.startsWith("light-dark(")) {
    const raw = getComputedStyle(host).getPropertyValue(expr).trim();
    return raw !== "" && !raw.startsWith("light-dark(") ? raw : fallback;
  }
  return computedColor;
}

function readTheme(host: HTMLElement): ChartTheme {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") {
    return defaultChartTheme;
  }
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  host.append(probe);
  try {
    const color = (token: string, fallback: string): string =>
      resolveCssColor(host, probe, `var(${token})`, fallback);
    const font = getComputedStyle(host).fontFamily || defaultChartTheme.font;
    return {
      fg: color("--nimbo-fg", defaultChartTheme.fg),
      fg2: color("--nimbo-fg-2", defaultChartTheme.fg2),
      muted: color("--nimbo-muted", defaultChartTheme.muted),
      border: color("--nimbo-border-2", defaultChartTheme.border),
      surface: color("--nimbo-surface", defaultChartTheme.surface),
      tipBg: color("--nimbo-tip-bg", defaultChartTheme.tipBg),
      tipFg: color("--nimbo-tip-fg", defaultChartTheme.tipFg),
      font,
      palette: [
        color("--nimbo-client", defaultChartTheme.palette[0] ?? "#2563eb"),
        color("--nimbo-ok", defaultChartTheme.palette[1] ?? "#16a34a"),
        color("--nimbo-warn", defaultChartTheme.palette[2] ?? "#d97706"),
        color("--nimbo-err", defaultChartTheme.palette[3] ?? "#dc2626"),
        color("--nimbo-ansi-5", defaultChartTheme.palette[4] ?? "#9333ea"),
        color("--nimbo-ansi-6", defaultChartTheme.palette[5] ?? "#0891b2"),
        color("--nimbo-ansi-4", defaultChartTheme.palette[6] ?? "#4f46e5"),
        color("--nimbo-ansi-13", defaultChartTheme.palette[7] ?? "#db2777"),
      ],
    };
  } finally {
    probe.remove();
  }
}

function canUseCanvas(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return typeof canvas.getContext === "function" && canvas.getContext("2d") !== null;
  } catch {
    return false;
  }
}

function paintFallbackSvg(): void {
  const host = fallbackHost.value;
  if (host === null) return;
  const svg = renderChartSvg(effectiveSpec.value);
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.tagName.toLowerCase() === "svg") {
    host.replaceChildren(document.importNode(root, true));
  }
}

let mounted: MountedChart | undefined;
let resizeObserver: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let mediaQuery: MediaQueryList | undefined;
let mediaListener: (() => void) | undefined;
const lifecycle = { disposed: false, seq: 0 };

const isStale = (seq: number): boolean => lifecycle.disposed || seq !== lifecycle.seq;

async function syncChart(): Promise<void> {
  const host = canvasHost.value;
  const container = rootEl.value;
  if (host === null || container === null || lifecycle.disposed) return;
  lifecycle.seq += 1;
  const seq = lifecycle.seq;

  if (!canUseCanvas()) {
    usingFallback.value = true;
    chartMounted.value = true;
    paintFallbackSvg();
    return;
  }

  try {
    const { mountEChart } = await import("./echartsEngine.js");
    if (isStale(seq)) return;
    const theme = readTheme(container);
    const option = buildEChartsOption(effectiveSpec.value, theme);
    if (mounted === undefined) {
      mounted = mountEChart(host, option);
    } else {
      mounted.update(option);
    }
    usingFallback.value = false;
    chartMounted.value = true;
  } catch {
    if (isStale(seq)) return;
    usingFallback.value = true;
    chartMounted.value = true;
    paintFallbackSvg();
  }
}

function onSelectX(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) {
    pickedX.value = target.value;
  }
}

function onSelectY(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) {
    if (target.value === allNumericValue) {
      const x = effectiveSpec.value.x;
      const numeric = effectiveSpec.value.numericColumns.filter((name) => name !== x);
      pickedY.value = numeric.length > 0 ? numeric : effectiveSpec.value.numericColumns;
    } else {
      pickedY.value = [target.value];
    }
  }
}

onMounted(() => {
  const host = canvasHost.value;
  if (host !== null && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      mounted?.resize();
    });
    resizeObserver.observe(host);
  }
  if (typeof MutationObserver !== "undefined") {
    const bump = (): void => {
      themeTick.value += 1;
    };
    themeObserver = new MutationObserver(bump);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    const ovRoot = rootEl.value?.closest(".jsnb-ov");
    if (ovRoot && ovRoot !== document.documentElement) {
      themeObserver.observe(ovRoot, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaListener = () => {
      themeTick.value += 1;
    };
    mediaQuery.addEventListener("change", mediaListener);
  }
  void syncChart();
});

watch(
  [effectiveSpec, themeTick],
  () => {
    void syncChart();
  },
  { flush: "post" },
);

watch(
  [usingFallback, fallbackHost, effectiveSpec],
  ([isFallback]) => {
    if (isFallback) paintFallbackSvg();
  },
  { flush: "post" },
);

onBeforeUnmount(() => {
  lifecycle.disposed = true;
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  if (mediaQuery !== undefined && mediaListener !== undefined) {
    mediaQuery.removeEventListener("change", mediaListener);
  }
  mounted?.dispose();
  mounted = undefined;
});

const chartHeightStyle = computed(() => ({
  blockSize: `${(effectiveSpec.value.height / 16).toFixed(3)}rem`,
}));
</script>

<template>
  <div
    ref="rootEl"
    data-part="chart"
    :data-chart-type="effectiveSpec.type"
    :data-rendered="chartMounted ? '' : undefined"
    class="ov:mx-2 ov:my-1 ov:flex ov:flex-col ov:gap-1.5"
  >
    <div
      v-if="interactive"
      data-part="chart-controls"
      class="ov:flex ov:flex-wrap ov:items-center ov:gap-x-3 ov:gap-y-1 ov:border-be ov:border-border ov:pbe-1.5 ov:text-meta ov:text-fg-2"
    >
      <div
        data-part="chart-type"
        role="group"
        aria-label="Chart type"
        class="ov:inline-flex ov:rounded-box ov:bg-surface-3 ov:p-0.5"
      >
        <button
          v-for="kind in chartTypes"
          :key="kind"
          type="button"
          data-part="chart-type-btn"
          :data-type="kind"
          :aria-pressed="effectiveSpec.type === kind"
          :data-state="effectiveSpec.type === kind ? 'on' : 'off'"
          class="ov:cursor-pointer ov:rounded-box ov:border-0 ov:bg-transparent ov:px-1.75 ov:py-0.25 ov:font-inherit ov:text-meta ov:text-fg-2 ov:hover:text-fg ov:data-[state=on]:bg-surface ov:data-[state=on]:font-medium ov:data-[state=on]:text-fg"
          @click="pickedType = kind"
        >
          {{ typeLabels[kind] }}
        </button>
      </div>

      <label class="ov:inline-flex ov:items-center ov:gap-1">
        <span>X</span>
        <select
          data-part="chart-x"
          aria-label="X-axis column"
          :value="effectiveSpec.x"
          class="ov:cursor-pointer ov:rounded-box ov:border ov:border-border-2 ov:bg-surface ov:px-1.5 ov:py-0.25 ov:font-inherit ov:text-meta ov:text-fg"
          @change="onSelectX"
        >
          <option v-for="col in effectiveSpec.columns" :key="col.name" :value="col.name">
            {{ col.name }}
          </option>
        </select>
      </label>

      <label class="ov:inline-flex ov:items-center ov:gap-1">
        <span>Y</span>
        <select
          data-part="chart-y"
          aria-label="Y-axis column"
          :value="selectedYValue"
          class="ov:cursor-pointer ov:rounded-box ov:border ov:border-border-2 ov:bg-surface ov:px-1.5 ov:py-0.25 ov:font-inherit ov:text-meta ov:text-fg"
          @change="onSelectY"
        >
          <option
            v-if="effectiveSpec.numericColumns.length > 1 && effectiveSpec.type !== 'pie'"
            :value="allNumericValue"
          >
            All numeric ({{ effectiveSpec.numericColumns.length }})
          </option>
          <option v-for="col in effectiveSpec.numericColumns" :key="col" :value="col">
            {{ col }}
          </option>
        </select>
      </label>

      <button
        v-if="canStack"
        type="button"
        data-part="chart-stacked"
        :aria-pressed="effectiveSpec.stacked"
        :data-state="effectiveSpec.stacked ? 'on' : 'off'"
        class="ov:cursor-pointer ov:rounded-box ov:border ov:border-border ov:bg-surface-2 ov:px-1.75 ov:py-0.25 ov:font-inherit ov:text-meta ov:text-fg-2 ov:hover:text-fg ov:data-[state=on]:border-border-2 ov:data-[state=on]:bg-surface ov:data-[state=on]:font-medium ov:data-[state=on]:text-fg"
        @click="pickedStacked = !effectiveSpec.stacked"
      >
        Stacked
      </button>
    </div>

    <div
      v-show="!usingFallback"
      ref="canvasHost"
      data-part="chart-canvas"
      :style="chartHeightStyle"
      class="ov:inline-full ov:min-inline-0"
    />
    <div
      v-if="usingFallback"
      ref="fallbackHost"
      data-part="chart-fallback"
      class="ov:inline-full ov:overflow-x-auto"
    />
  </div>
</template>
