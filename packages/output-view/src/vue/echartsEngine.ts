// Lazy-loaded, tree-shaken Apache ECharts runtime: imported dynamically only when a chart renders.
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import type { ChartEChartsOption } from "../model/chartSpec.js";

echarts.use([
  BarChart,
  LineChart,
  ScatterChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  DataZoomComponent,
  CanvasRenderer,
]);

export type MountedChart = {
  readonly update: (option: ChartEChartsOption) => void;
  readonly resize: () => void;
  readonly dispose: () => void;
};

/** Mounts a tree-shaken ECharts canvas instance into `container`. */
export function mountEChart(container: HTMLElement, option: ChartEChartsOption): MountedChart {
  const existing = echarts.getInstanceByDom(container);
  const instance = existing ?? echarts.init(container, undefined, { renderer: "canvas" });
  instance.setOption(option, true);
  return {
    update: (next) => {
      instance.setOption(next, true);
    },
    resize: () => {
      instance.resize();
    },
    dispose: () => {
      instance.dispose();
    },
  };
}
