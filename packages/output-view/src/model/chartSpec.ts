// Pure chart model: payload parsing, column inference, ECharts option building, and inline SVG fallback rendering
// for bar, line, area, scatter, and pie charts. Runs cleanly in both Node (HTML export / tests) and the browser.
import type { EChartsCoreOption } from "echarts/core";

import { escapeHtml } from "./htmlValue.js";
import { toPlain } from "./plain.js";

/** The MIME type emitted by server `display.chart()`. */
export const chartMime = "application/vnd.jsnb.chart+json";

export const chartTypes = ["bar", "line", "area", "scatter", "pie"] as const;
export type ChartType = (typeof chartTypes)[number];

export type ChartRow = Readonly<Record<string, unknown>>;

export type ChartPayload = {
  readonly type?: ChartType;
  readonly x?: string;
  readonly y?: string | readonly string[];
  readonly stacked?: boolean;
  readonly title?: string;
  readonly height?: number;
  readonly rows: readonly unknown[];
};

export type ChartColumnKind = "number" | "date" | "string" | "other";

export type ChartColumnInfo = {
  readonly name: string;
  readonly kind: ChartColumnKind;
  readonly numericCount: number;
};

export type ResolvedChartSpec = {
  readonly type: ChartType;
  readonly x: string;
  readonly y: readonly string[];
  readonly stacked: boolean;
  readonly title: string | undefined;
  readonly height: number;
  readonly rows: readonly ChartRow[];
  readonly columns: readonly ChartColumnInfo[];
  readonly numericColumns: readonly string[];
};

export type ChartTheme = {
  readonly fg: string;
  readonly fg2: string;
  readonly muted: string;
  readonly border: string;
  readonly surface: string;
  readonly tipBg: string;
  readonly tipFg: string;
  readonly font: string;
  readonly palette: readonly string[];
};

/** Default fallback theme values used in SSR/jsdom or when CSS tokens are unavailable. */
export const defaultChartTheme: ChartTheme = {
  fg: "#18181b",
  fg2: "#52525b",
  muted: "#71717a",
  border: "#e4e4e7",
  surface: "#ffffff",
  tipBg: "#18181b",
  tipFg: "#fafafa",
  font: "system-ui, -apple-system, sans-serif",
  palette: ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#9333ea", "#0891b2", "#4f46e5", "#db2777"],
};

/** CSS custom-property palette used by inline SVG charts so they adapt automatically to light/dark themes. */
const svgPalette: readonly string[] = [
  "var(--nimbo-client, #2563eb)",
  "var(--nimbo-ok, #16a34a)",
  "var(--nimbo-warn, #d97706)",
  "var(--nimbo-err, #dc2626)",
  "var(--nimbo-ansi-5, #9333ea)",
  "var(--nimbo-ansi-6, #0891b2)",
  "var(--nimbo-ansi-4, #4f46e5)",
  "var(--nimbo-ansi-13, #db2777)",
];

const isoDatePattern = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/u;
const maxInferScanRows = 200;
const maxAutoSeries = 6;
const minChartHeight = 180;
const maxChartHeight = 720;
const defaultChartHeight = 320;
const maxTabularChartRows = 5000;

export function isChartType(value: unknown): value is ChartType {
  return (
    value === "bar" ||
    value === "line" ||
    value === "area" ||
    value === "scatter" ||
    value === "pie"
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function labelOf(value: unknown, fallbackIndex: number): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return String(fallbackIndex + 1);
}

/** Converts an array of raw items (wire-form or plain) into plain chart row objects. */
export function normalizeChartRows(rows: readonly unknown[], root?: unknown): ChartRow[] {
  const plainList = root === undefined ? rows : toPlain(rows, root);
  const items: readonly unknown[] = Array.isArray(plainList) ? plainList : rows;
  const capped = items.slice(0, maxTabularChartRows);
  if (capped.length === 0) return [];

  const hasRecord = capped.some((item) => isPlainRecord(item));
  if (!hasRecord) {
    const out: ChartRow[] = [];
    for (let i = 0; i < capped.length; i += 1) {
      const n = finiteNumber(capped[i]);
      if (n !== undefined) out.push({ index: String(i + 1), value: n });
    }
    return out;
  }

  const out: ChartRow[] = [];
  for (const item of capped) {
    if (!isPlainRecord(item)) continue;
    const rec: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(item)) {
      if (key === "$class") continue;
      rec[key] = val;
    }
    out.push(rec);
  }
  return out;
}

/** Infers column names and kinds from normalized chart rows. */
export function analyzeChartColumns(rows: readonly ChartRow[]): ChartColumnInfo[] {
  const sample = rows.slice(0, maxInferScanRows);
  const stats = new Map<
    string,
    { nonNull: number; numeric: number; date: number; string: number }
  >();

  for (const row of sample) {
    for (const [key, value] of Object.entries(row)) {
      let entry = stats.get(key);
      if (entry === undefined) {
        entry = { nonNull: 0, numeric: 0, date: 0, string: 0 };
        stats.set(key, entry);
      }
      if (value === null || value === undefined) continue;
      entry.nonNull += 1;
      if (typeof value === "number" && Number.isFinite(value)) {
        entry.numeric += 1;
      } else if (typeof value === "string") {
        if (isoDatePattern.test(value)) entry.date += 1;
        else entry.string += 1;
      }
    }
  }

  const columns: ChartColumnInfo[] = [];
  for (const [name, entry] of stats) {
    let kind: ChartColumnKind = "other";
    if (entry.nonNull > 0) {
      if (entry.numeric > 0 && entry.numeric >= entry.nonNull * 0.5) kind = "number";
      else if (entry.date > 0 && entry.date >= entry.nonNull * 0.5) kind = "date";
      else if (entry.string > 0 || entry.date > 0) kind = "string";
    }
    columns.push({ name, kind, numericCount: entry.numeric });
  }
  return columns;
}

/** Whether a wire-form or plain JSON value is a tabular array of objects with at least one numeric column. */
export function canChartTabular(json: unknown, root: unknown = json): boolean {
  if (!Array.isArray(json) || json.length === 0) return false;
  const sample = toPlain(json.slice(0, maxInferScanRows), root);
  if (!Array.isArray(sample) || sample.length === 0) return false;
  if (!sample.some((item) => isPlainRecord(item))) return false;
  const rows = normalizeChartRows(sample);
  return analyzeChartColumns(rows).some((col) => col.kind === "number");
}

/** Builds a default ChartPayload from tabular JSON data (for 1-click "Chart This"). */
export function tabularChartPayload(json: unknown, root: unknown = json): ChartPayload | undefined {
  if (!Array.isArray(json) || json.length === 0) return undefined;
  const plain = toPlain(json.slice(0, maxTabularChartRows), root);
  if (!Array.isArray(plain) || plain.length === 0) return undefined;
  if (!plain.some((item) => isPlainRecord(item))) return undefined;
  const rows = normalizeChartRows(plain);
  if (rows.length === 0) return undefined;
  const columns = analyzeChartColumns(rows);
  if (!columns.some((col) => col.kind === "number")) return undefined;
  return { type: "bar", rows };
}

/** Parses `application/vnd.jsnb.chart+json` text into a ChartPayload, or undefined when invalid. */
export function parseChartPayload(data: string): ChartPayload | undefined {
  try {
    const parsed: unknown = JSON.parse(data);
    if (!isPlainRecord(parsed)) return undefined;
    const rawRows = parsed.rows;
    if (!Array.isArray(rawRows)) return undefined;
    const rawType = parsed.type;
    const rawX = parsed.x;
    const rawY = parsed.y;
    const rawStacked = parsed.stacked;
    const rawTitle = parsed.title;
    const rawHeight = parsed.height;

    let y: string | readonly string[] | undefined;
    if (typeof rawY === "string" && rawY !== "") {
      y = rawY;
    } else if (Array.isArray(rawY)) {
      const list = rawY.filter((item): item is string => typeof item === "string" && item !== "");
      if (list.length > 0) y = list;
    }

    return {
      ...(isChartType(rawType) ? { type: rawType } : {}),
      ...(typeof rawX === "string" && rawX !== "" ? { x: rawX } : {}),
      ...(y === undefined ? {} : { y }),
      ...(typeof rawStacked === "boolean" ? { stacked: rawStacked } : {}),
      ...(typeof rawTitle === "string" && rawTitle !== "" ? { title: rawTitle } : {}),
      ...(typeof rawHeight === "number" && Number.isFinite(rawHeight) ? { height: rawHeight } : {}),
      rows: rawRows,
    };
  } catch {
    return undefined;
  }
}

/** Resolves defaults (chart type, x column, y series, height, stacked) for a ChartPayload. */
export function resolveChartSpec(payload: ChartPayload): ResolvedChartSpec {
  const plainRows = toPlain(payload.rows);
  const rows = normalizeChartRows(Array.isArray(plainRows) ? plainRows : payload.rows);
  const columns = analyzeChartColumns(rows);
  const numericColumns = columns.filter((col) => col.kind === "number").map((col) => col.name);
  const allNames = columns.map((col) => col.name);

  const type: ChartType = payload.type ?? "bar";

  const explicitY =
    typeof payload.y === "string"
      ? payload.y === ""
        ? []
        : [payload.y]
      : payload.y === undefined
        ? []
        : payload.y.filter((name) => name !== "");
  const explicitYSet = new Set(explicitY);

  const detectedX =
    columns.find(
      (col) => (col.kind === "date" || col.kind === "string") && !explicitYSet.has(col.name),
    )?.name ??
    allNames.find((name) => !explicitYSet.has(name)) ??
    allNames[0] ??
    "index";

  const x = payload.x !== undefined && payload.x !== "" ? payload.x : detectedX;

  let y: readonly string[];
  if (explicitY.length > 0) {
    y = explicitY;
  } else {
    const candidates = numericColumns.filter((name) => name !== x);
    y = (candidates.length > 0 ? candidates : numericColumns).slice(0, maxAutoSeries);
  }

  const rawHeight = payload.height ?? defaultChartHeight;
  const height = Math.max(minChartHeight, Math.min(maxChartHeight, Math.round(rawHeight)));

  return {
    type,
    x,
    y,
    stacked: payload.stacked === true,
    title: payload.title,
    height,
    rows,
    columns,
    numericColumns,
  };
}

/** Structured ECharts option object (typed via type-only import; zero runtime ECharts dependency). */
export type ChartEChartsOption = EChartsCoreOption;

/** Builds an ECharts option object matching the resolved spec and current theme tokens. */
export function buildEChartsOption(
  spec: ResolvedChartSpec,
  theme: ChartTheme = defaultChartTheme,
): ChartEChartsOption {
  const hasTitle = spec.title !== undefined && spec.title.trim() !== "";
  const multiSeries = spec.y.length > 1;
  const showLegend = spec.type === "pie" || multiSeries;
  const textStyle = { fontFamily: theme.font, color: theme.fg2, fontSize: 11 };

  const title = hasTitle
    ? {
        text: spec.title,
        left: 12,
        top: 8,
        textStyle: {
          color: theme.fg,
          fontFamily: theme.font,
          fontSize: 13,
          fontWeight: 600,
        },
      }
    : undefined;

  const legend = showLegend
    ? {
        show: true,
        type: "scroll",
        bottom: 6,
        textStyle: { color: theme.fg2, fontFamily: theme.font, fontSize: 11 },
        pageTextStyle: { color: theme.muted },
        pageIconColor: theme.fg2,
        pageIconInactiveColor: theme.border,
      }
    : { show: false };

  const baseTooltip = {
    backgroundColor: theme.tipBg,
    borderColor: theme.border,
    borderWidth: 1,
    textStyle: { color: theme.tipFg, fontFamily: theme.font, fontSize: 12 },
    confine: true,
  };

  if (spec.type === "pie") {
    const yKey = spec.y[0];
    const pieData =
      yKey === undefined
        ? []
        : spec.rows.flatMap((row, idx) => {
            const val = finiteNumber(row[yKey]);
            if (val === undefined || val < 0) return [];
            return [{ name: labelOf(row[spec.x], idx), value: val }];
          });
    return {
      backgroundColor: "transparent",
      animationDuration: 250,
      color: [...theme.palette],
      textStyle,
      ...(title === undefined ? {} : { title }),
      tooltip: {
        ...baseTooltip,
        trigger: "item",
        formatter: "{b}: {c} ({d}%)",
      },
      legend,
      series: [
        {
          name: yKey ?? "Value",
          type: "pie",
          radius: ["36%", "68%"],
          center: ["50%", hasTitle ? "52%" : "47%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: theme.surface, borderWidth: 1 },
          label: { color: theme.fg2, fontSize: 11 },
          data: pieData,
        },
      ],
    };
  }

  const xCol = spec.columns.find((col) => col.name === spec.x);
  const numericScatterX = spec.type === "scatter" && xCol?.kind === "number";
  const xLabels = spec.rows.map((row, idx) => labelOf(row[spec.x], idx));

  const topPad = hasTitle ? 40 : 18;
  const bottomPad = showLegend ? 42 : 24;
  const useDataZoom = spec.type !== "scatter" && spec.rows.length > 24;

  const axisLine = { lineStyle: { color: theme.border } };
  const splitLine = { lineStyle: { color: theme.border, opacity: 0.55 } };
  const axisLabel = { color: theme.fg2, fontSize: 11 };

  const series = spec.y.map((yKey) => {
    if (spec.type === "scatter") {
      const data = spec.rows.flatMap((row, idx) => {
        const yVal = finiteNumber(row[yKey]);
        if (yVal === undefined) return [];
        if (numericScatterX) {
          const xVal = finiteNumber(row[spec.x]);
          return xVal === undefined ? [] : [[xVal, yVal]];
        }
        return [[labelOf(row[spec.x], idx), yVal]];
      });
      return {
        name: yKey,
        type: "scatter",
        symbolSize: 8,
        emphasis: { focus: "series" },
        data,
      };
    }

    const values = spec.rows.map((row) => finiteNumber(row[yKey]) ?? null);
    if (spec.type === "bar") {
      return {
        name: yKey,
        type: "bar",
        barMaxWidth: 44,
        ...(spec.stacked ? { stack: "total" } : {}),
        itemStyle: { borderRadius: spec.stacked ? 0 : [3, 3, 0, 0] },
        emphasis: { focus: "series" },
        data: values,
      };
    }

    const isArea = spec.type === "area";
    return {
      name: yKey,
      type: "line",
      smooth: 0.15,
      showSymbol: spec.rows.length <= 30,
      symbolSize: 6,
      ...(spec.stacked ? { stack: "total" } : {}),
      ...(isArea ? { areaStyle: { opacity: spec.stacked ? 0.45 : 0.2 } } : {}),
      emphasis: { focus: "series" },
      data: values,
    };
  });

  return {
    backgroundColor: "transparent",
    animationDuration: 250,
    color: [...theme.palette],
    textStyle,
    ...(title === undefined ? {} : { title }),
    tooltip: {
      ...baseTooltip,
      trigger: spec.type === "scatter" ? "item" : "axis",
      axisPointer: {
        type: spec.type === "bar" ? "shadow" : "cross",
        lineStyle: { color: theme.muted },
        crossStyle: { color: theme.muted },
      },
    },
    legend,
    grid: {
      containLabel: true,
      left: 16,
      right: 20,
      top: topPad,
      bottom: bottomPad,
    },
    ...(useDataZoom
      ? { dataZoom: [{ type: "inside", xAxisIndex: 0, zoomOnMouseWheel: "shift" }] }
      : {}),
    xAxis: numericScatterX
      ? {
          type: "value",
          name: spec.x,
          nameTextStyle: { color: theme.muted, fontSize: 11 },
          axisLine,
          splitLine,
          axisLabel,
        }
      : {
          type: "category",
          data: xLabels,
          boundaryGap: spec.type === "bar",
          axisLine,
          axisTick: { alignWithLabel: true, lineStyle: { color: theme.border } },
          axisLabel: { ...axisLabel, hideOverlap: true },
        },
    yAxis: {
      type: "value",
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine,
      axisLabel,
    },
    series,
  };
}

function formatTick(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/u, "");
}

function svgColor(index: number): string {
  return svgPalette[index % svgPalette.length] ?? "#2563eb";
}

function renderPieSvg(spec: ResolvedChartSpec, width: number, height: number): string {
  const yKey = spec.y[0];
  const slices =
    yKey === undefined
      ? []
      : spec.rows.flatMap((row, idx) => {
          const val = finiteNumber(row[yKey]);
          if (val === undefined || val <= 0) return [];
          return [{ label: labelOf(row[spec.x], idx), value: val }];
        });
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const titleOffset = spec.title ? 28 : 8;
  const cx = Math.round(width * 0.36);
  const cy = Math.round(titleOffset + (height - titleOffset) / 2);
  const outerR = Math.max(24, Math.min(cx - 20, (height - titleOffset) / 2 - 16));
  const innerR = Math.round(outerR * 0.5);

  const parts: string[] = [];
  if (spec.title) {
    parts.push(
      `<text x="16" y="20" fill="currentColor" font-size="13" font-weight="600">${escapeHtml(spec.title)}</text>`,
    );
  }
  if (total <= 0) {
    parts.push(
      `<text x="${String(width / 2)}" y="${String(height / 2)}" text-anchor="middle" fill="currentColor" opacity="0.6">No positive numeric data to chart</text>`,
    );
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}" role="img" aria-label="${escapeHtml(spec.title ?? "pie chart")}" style="display:block;width:100%;max-width:${String(width / 16)}rem;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:0.6875rem;color:var(--nimbo-fg,currentColor)">${parts.join("")}</svg>`;
  }

  let angle = -Math.PI / 2;
  slices.forEach((slice, idx) => {
    const frac = slice.value / total;
    const sweep = frac * Math.PI * 2;
    const color = svgColor(idx);
    const pct = `${(frac * 100).toFixed(1)}%`;
    if (slices.length === 1) {
      parts.push(
        `<circle cx="${String(cx)}" cy="${String(cy)}" r="${String(outerR)}" fill="${color}"><title>${escapeHtml(slice.label)}: ${escapeHtml(formatTick(slice.value))} (${pct})</title></circle>`,
      );
      parts.push(
        `<circle cx="${String(cx)}" cy="${String(cy)}" r="${String(innerR)}" fill="var(--nimbo-bg, #fff)"/>`,
      );
    } else {
      const end = angle + sweep;
      const x1 = cx + outerR * Math.cos(angle);
      const y1 = cy + outerR * Math.sin(angle);
      const x2 = cx + outerR * Math.cos(end);
      const y2 = cy + outerR * Math.sin(end);
      const x3 = cx + innerR * Math.cos(end);
      const y3 = cy + innerR * Math.sin(end);
      const x4 = cx + innerR * Math.cos(angle);
      const y4 = cy + innerR * Math.sin(angle);
      const large = sweep > Math.PI ? 1 : 0;
      const d = `M${x1.toFixed(1)},${y1.toFixed(1)} A${String(outerR)},${String(outerR)} 0 ${String(large)},1 ${x2.toFixed(1)},${y2.toFixed(1)} L${x3.toFixed(1)},${y3.toFixed(1)} A${String(innerR)},${String(innerR)} 0 ${String(large)},0 ${x4.toFixed(1)},${y4.toFixed(1)} Z`;
      parts.push(
        `<path d="${d}" fill="${color}" stroke="var(--nimbo-bg, #fff)" stroke-width="1"><title>${escapeHtml(slice.label)}: ${escapeHtml(formatTick(slice.value))} (${pct})</title></path>`,
      );
      angle = end;
    }
  });

  // Legend on the right
  const legendX = cx + outerR + 24;
  const maxLegend = Math.min(
    slices.length,
    Math.max(1, Math.floor((height - titleOffset - 12) / 18)),
  );
  for (let i = 0; i < maxLegend; i += 1) {
    const slice = slices[i];
    if (slice === undefined) continue;
    const ly = titleOffset + 18 + i * 18;
    const pct = `${((slice.value / total) * 100).toFixed(0)}%`;
    const shortLabel = slice.label.length > 18 ? `${slice.label.slice(0, 17)}…` : slice.label;
    parts.push(
      `<rect x="${String(legendX)}" y="${String(ly - 8)}" width="10" height="10" rx="2" fill="${svgColor(i)}"/>`,
    );
    parts.push(
      `<text x="${String(legendX + 15)}" y="${String(ly + 1)}" fill="currentColor" opacity="0.85">${escapeHtml(shortLabel)} (${pct})</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}" role="img" aria-label="${escapeHtml(spec.title ?? "pie chart")}" style="display:block;width:100%;max-width:${String(width / 16)}rem;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:0.6875rem;color:var(--nimbo-fg,currentColor)">${parts.join("")}</svg>`;
}

/** Renders a self-contained inline SVG fallback for offline HTML exports and non-canvas environments. */
export function renderChartSvg(spec: ResolvedChartSpec, width = 640): string {
  const w = Math.max(280, Math.round(width));
  const h = spec.height;
  if (spec.type === "pie") return renderPieSvg(spec, w, h);

  const hasLegend = spec.y.length > 1;
  const pad = {
    top: spec.title ? 34 : 18,
    right: 20,
    bottom: hasLegend ? 56 : 38,
    left: 56,
  };
  const plotW = Math.max(40, w - pad.left - pad.right);
  const plotH = Math.max(40, h - pad.top - pad.bottom);

  const parts: string[] = [];
  if (spec.title) {
    parts.push(
      `<text x="${String(pad.left)}" y="20" fill="currentColor" font-size="13" font-weight="600">${escapeHtml(spec.title)}</text>`,
    );
  }

  const seriesValues = spec.y.map((yKey) => spec.rows.map((row) => finiteNumber(row[yKey])));
  const hasAny = seriesValues.some((vals) => vals.some((v) => v !== undefined));

  if (spec.rows.length === 0 || spec.y.length === 0 || !hasAny) {
    parts.push(
      `<text x="${String(w / 2)}" y="${String(h / 2)}" text-anchor="middle" fill="currentColor" opacity="0.6">No numeric data to chart</text>`,
    );
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(w)} ${String(h)}" role="img" aria-label="${escapeHtml(spec.title ?? `${spec.type} chart`)}" style="display:block;width:100%;max-width:${String(w / 16)}rem;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:0.6875rem;color:var(--nimbo-fg,currentColor)">${parts.join("")}</svg>`;
  }

  let minY = spec.type === "bar" || spec.type === "area" ? 0 : Infinity;
  let maxY = spec.type === "bar" || spec.type === "area" ? 0 : -Infinity;

  if (spec.stacked && (spec.type === "bar" || spec.type === "area" || spec.type === "line")) {
    for (let r = 0; r < spec.rows.length; r += 1) {
      let pos = 0;
      let neg = 0;
      for (const vals of seriesValues) {
        const v = vals[r];
        if (v === undefined) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      minY = Math.min(minY, neg);
      maxY = Math.max(maxY, pos);
    }
  } else {
    for (const vals of seriesValues) {
      for (const v of vals) {
        if (v === undefined) continue;
        minY = Math.min(minY, v);
        maxY = Math.max(maxY, v);
      }
    }
  }
  if (!Number.isFinite(minY)) minY = 0;
  if (!Number.isFinite(maxY)) maxY = 1;
  const spanY = maxY - minY || 1;
  const yToPx = (y: number): number => pad.top + plotH - ((y - minY) / spanY) * plotH;

  // Gridlines + Y-axis labels
  const ticks = 4;
  for (let i = 0; i <= ticks; i += 1) {
    const val = minY + (spanY * i) / ticks;
    const py = yToPx(val);
    parts.push(
      `<line x1="${String(pad.left)}" x2="${String(pad.left + plotW)}" y1="${py.toFixed(1)}" y2="${py.toFixed(1)}" stroke="currentColor" stroke-opacity="0.14"/>`,
    );
    parts.push(
      `<text x="${String(pad.left - 8)}" y="${(py + 4).toFixed(1)}" text-anchor="end" fill="currentColor" opacity="0.72">${escapeHtml(formatTick(val))}</text>`,
    );
  }

  const count = spec.rows.length;
  const xPos = (idx: number): number => {
    if (spec.type === "bar") return pad.left + ((idx + 0.5) / count) * plotW;
    if (count === 1) return pad.left + plotW / 2;
    return pad.left + (idx / (count - 1)) * plotW;
  };

  // X-axis labels
  const labelStep = Math.max(1, Math.ceil(count / 8));
  spec.rows.forEach((row, idx) => {
    if (idx % labelStep !== 0 && idx !== count - 1) return;
    const raw = labelOf(row[spec.x], idx);
    const short = raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
    parts.push(
      `<text x="${xPos(idx).toFixed(1)}" y="${String(pad.top + plotH + 18)}" text-anchor="middle" fill="currentColor" opacity="0.72">${escapeHtml(short)}</text>`,
    );
  });

  if (spec.type === "bar") {
    const step = plotW / count;
    const groupW = Math.max(3, step * 0.72);
    const baseline = yToPx(0);
    if (spec.stacked) {
      const barW = groupW;
      for (let r = 0; r < count; r += 1) {
        let posAcc = 0;
        let negAcc = 0;
        const xLabel = labelOf(spec.rows[r]?.[spec.x], r);
        spec.y.forEach((yKey, sIdx) => {
          const val = seriesValues[sIdx]?.[r];
          if (val === undefined) return;
          const start = val >= 0 ? posAcc : negAcc;
          const end = start + val;
          if (val >= 0) posAcc = end;
          else negAcc = end;
          const y1 = yToPx(start);
          const y2 = yToPx(end);
          const top = Math.min(y1, y2);
          const barH = Math.max(1, Math.abs(y2 - y1));
          parts.push(
            `<rect x="${(xPos(r) - barW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${svgColor(sIdx)}" opacity="0.88"><title>${escapeHtml(xLabel)} · ${escapeHtml(yKey)}: ${escapeHtml(formatTick(val))}</title></rect>`,
          );
        });
      }
    } else {
      const barW = Math.max(2, groupW / spec.y.length);
      spec.y.forEach((yKey, sIdx) => {
        const vals = seriesValues[sIdx] ?? [];
        vals.forEach((val, r) => {
          if (val === undefined) return;
          const xLabel = labelOf(spec.rows[r]?.[spec.x], r);
          const top = Math.min(baseline, yToPx(val));
          const barH = Math.max(1, Math.abs(baseline - yToPx(val)));
          const x = xPos(r) - groupW / 2 + sIdx * barW;
          parts.push(
            `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(1, barW - 1).toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${svgColor(sIdx)}" opacity="0.88"><title>${escapeHtml(xLabel)} · ${escapeHtml(yKey)}: ${escapeHtml(formatTick(val))}</title></rect>`,
          );
        });
      });
    }
  } else {
    const baseline = yToPx(Math.max(minY, 0));
    const cumulative = Array.from({ length: count }, () => 0);
    spec.y.forEach((yKey, sIdx) => {
      const color = svgColor(sIdx);
      const vals = seriesValues[sIdx] ?? [];
      const coords: {
        readonly idx: number;
        readonly x: number;
        readonly y: number;
        readonly raw: number;
        readonly base: number;
      }[] = [];
      for (let r = 0; r < count; r += 1) {
        const val = vals[r];
        if (val === undefined) continue;
        const prev = spec.stacked ? (cumulative[r] ?? 0) : 0;
        const next = prev + val;
        if (spec.stacked) cumulative[r] = next;
        coords.push({
          idx: r,
          x: xPos(r),
          y: yToPx(next),
          raw: val,
          base: spec.stacked ? yToPx(prev) : baseline,
        });
      }
      if ((spec.type === "line" || spec.type === "area") && coords.length > 1) {
        if (spec.type === "area") {
          const upper = coords
            .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
            .join(" ");
          const lower = [...coords]
            .reverse()
            .map((pt) => `L${pt.x.toFixed(1)},${pt.base.toFixed(1)}`)
            .join(" ");
          parts.push(`<path d="${upper} ${lower} Z" fill="${color}" opacity="0.22"/>`);
        }
        const linePath = coords
          .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          .join(" ");
        parts.push(
          `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
        );
      }
      if (spec.type === "scatter" || coords.length <= 40) {
        const radius = spec.type === "scatter" ? 4.5 : 3;
        for (const pt of coords) {
          const xLabel = labelOf(spec.rows[pt.idx]?.[spec.x], pt.idx);
          parts.push(
            `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${String(radius)}" fill="${color}"><title>${escapeHtml(xLabel)} · ${escapeHtml(yKey)}: ${escapeHtml(formatTick(pt.raw))}</title></circle>`,
          );
        }
      }
    });
  }

  if (hasLegend) {
    let lx = pad.left;
    const ly = h - 12;
    spec.y.forEach((yKey, sIdx) => {
      parts.push(
        `<rect x="${String(lx)}" y="${String(ly - 8)}" width="9" height="9" rx="2" fill="${svgColor(sIdx)}"/>`,
      );
      parts.push(
        `<text x="${String(lx + 13)}" y="${String(ly)}" fill="currentColor" opacity="0.82">${escapeHtml(yKey)}</text>`,
      );
      lx += Math.min(140, yKey.length * 7 + 28);
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(w)} ${String(h)}" role="img" aria-label="${escapeHtml(spec.title ?? `${spec.type} chart`)}" style="display:block;width:100%;max-width:${String(w / 16)}rem;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:0.6875rem;color:var(--nimbo-fg,currentColor)">${parts.join("")}</svg>`;
}
