// Zero-dependency SVG chart renderer for client cells (`display.chart`): bar, line, area, scatter, and pie charts
// with multi-series & stacking, axes, gridlines, legend, native hover tooltips, and light/dark theme adaptation.

type ChartType = "bar" | "line" | "area" | "scatter" | "pie";

export type ChartOptions = {
  readonly type?: ChartType;
  readonly x?: string;
  readonly y?: string | readonly string[];
  readonly stacked?: boolean;
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly color?: string;
};

type RowRecord = Readonly<Record<string, unknown>>;

const svgNs = "http://www.w3.org/2000/svg";

const defaultPalette: readonly string[] = [
  "var(--nimbo-client, #2563eb)",
  "var(--nimbo-ok, #16a34a)",
  "var(--nimbo-warn, #d97706)",
  "var(--nimbo-err, #dc2626)",
  "var(--nimbo-ansi-5, #9333ea)",
  "var(--nimbo-ansi-6, #0891b2)",
  "var(--nimbo-ansi-4, #4f46e5)",
  "var(--nimbo-ansi-13, #db2777)",
];

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string | number>> = {},
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(svgNs, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function asRecord(value: unknown): RowRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function labelOf(value: unknown, index: number): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return String(index + 1);
}

function formatTick(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/u, "");
}

function normalizeRows(data: readonly unknown[]): RowRecord[] {
  if (data.length === 0) return [];
  const hasRecord = data.some((item) => asRecord(item) !== undefined);
  if (!hasRecord) {
    return data.flatMap((value, index) => {
      const n = finiteNumber(value);
      return n === undefined ? [] : [{ index: String(index + 1), value: n }];
    });
  }
  return data.flatMap((item) => {
    const rec = asRecord(item);
    return rec === undefined ? [] : [rec];
  });
}

function inferAxes(
  rows: readonly RowRecord[],
  options: ChartOptions,
): { readonly xKey: string; readonly yKeys: readonly string[] } {
  const keys: string[] = [];
  const numericCounts = new Map<string, number>();
  const nonNullCounts = new Map<string, number>();
  const stringOrDate = new Set<string>();

  for (const row of rows.slice(0, 200)) {
    for (const [k, v] of Object.entries(row)) {
      if (!nonNullCounts.has(k)) {
        keys.push(k);
        nonNullCounts.set(k, 0);
        numericCounts.set(k, 0);
      }
      if (v === null || v === undefined) continue;
      nonNullCounts.set(k, (nonNullCounts.get(k) ?? 0) + 1);
      if (typeof v === "number" && Number.isFinite(v)) {
        numericCounts.set(k, (numericCounts.get(k) ?? 0) + 1);
      } else if (typeof v === "string") {
        stringOrDate.add(k);
      }
    }
  }

  const numericKeys = keys.filter((k) => {
    const nn = nonNullCounts.get(k) ?? 0;
    const nc = numericCounts.get(k) ?? 0;
    return nn > 0 && nc >= nn * 0.5;
  });

  const explicitY =
    typeof options.y === "string"
      ? [options.y]
      : options.y === undefined
        ? []
        : [...options.y].filter((k) => k !== "");
  const explicitYSet = new Set(explicitY);

  const xKey =
    options.x ??
    keys.find((k) => stringOrDate.has(k) && !explicitYSet.has(k) && !numericKeys.includes(k)) ??
    keys.find((k) => !explicitYSet.has(k)) ??
    keys[0] ??
    "index";

  const yKeys =
    explicitY.length > 0
      ? explicitY
      : (numericKeys.filter((k) => k !== xKey).length > 0
          ? numericKeys.filter((k) => k !== xKey)
          : numericKeys
        ).slice(0, 6);

  return { xKey, yKeys };
}

function seriesColor(index: number, primary: string | undefined): string {
  if (index === 0 && primary !== undefined) return primary;
  return defaultPalette[index % defaultPalette.length] ?? "#2563eb";
}

function renderPie(
  svg: SVGSVGElement,
  rows: readonly RowRecord[],
  xKey: string,
  yKey: string | undefined,
  width: number,
  height: number,
  options: ChartOptions,
): void {
  const slices =
    yKey === undefined
      ? []
      : rows.flatMap((row, idx) => {
          const val = finiteNumber(row[yKey]);
          return val !== undefined && val > 0
            ? [{ label: labelOf(row[xKey], idx), value: val }]
            : [];
        });
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (total <= 0) {
    svg.append(
      el(
        "text",
        {
          x: width / 2,
          y: height / 2,
          "text-anchor": "middle",
          fill: "currentColor",
          opacity: 0.6,
        },
        "No positive numeric data to chart",
      ),
    );
    return;
  }

  const titleOffset = options.title ? 28 : 8;
  const cx = Math.round(width * 0.36);
  const cy = Math.round(titleOffset + (height - titleOffset) / 2);
  const outerR = Math.max(24, Math.min(cx - 20, (height - titleOffset) / 2 - 16));
  const innerR = Math.round(outerR * 0.5);

  let angle = -Math.PI / 2;
  slices.forEach((slice, idx) => {
    const frac = slice.value / total;
    const sweep = frac * Math.PI * 2;
    const color = seriesColor(idx, options.color);
    const pct = `${(frac * 100).toFixed(1)}%`;
    if (slices.length === 1) {
      const circle = el("circle", { cx, cy, r: outerR, fill: color });
      circle.append(el("title", {}, `${slice.label}: ${formatTick(slice.value)} (${pct})`));
      svg.append(circle);
      svg.append(
        el("circle", { cx, cy, r: innerR, fill: "var(--nimbo-code, var(--nimbo-bg, #fff))" }),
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
      const path = el("path", {
        d,
        fill: color,
        stroke: "var(--nimbo-code, var(--nimbo-bg, #fff))",
        "stroke-width": 1,
      });
      path.append(el("title", {}, `${slice.label}: ${formatTick(slice.value)} (${pct})`));
      svg.append(path);
      angle = end;
    }
  });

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
    svg.append(
      el("rect", {
        x: legendX,
        y: ly - 8,
        width: 10,
        height: 10,
        rx: 2,
        fill: seriesColor(i, options.color),
      }),
    );
    svg.append(
      el(
        "text",
        { x: legendX + 15, y: ly + 1, fill: "currentColor", opacity: 0.85 },
        `${shortLabel} (${pct})`,
      ),
    );
  }
}

/** Builds a responsive SVG element for `data` and `options`. */
export function createChart(data: readonly unknown[], options: ChartOptions = {}): SVGSVGElement {
  const type: ChartType = options.type ?? "bar";
  const width = Math.max(240, options.width ?? 640);
  const height = Math.max(160, options.height ?? 300);
  const rows = normalizeRows(data);
  const { xKey, yKeys } = inferAxes(rows, options);
  const stacked = options.stacked === true;

  const svg = el("svg", {
    viewBox: `0 0 ${String(width)} ${String(height)}`,
    role: "img",
    "aria-label": options.title ?? `${type} chart`,
    style:
      "display:block;width:100%;max-width:" +
      String(width / 16) +
      "rem;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:11px;color:var(--nimbo-fg,currentColor);",
  });

  if (options.title) {
    svg.append(
      el(
        "text",
        {
          x: type === "pie" ? 16 : 54,
          y: 20,
          fill: "currentColor",
          "font-size": 13,
          "font-weight": 600,
        },
        options.title,
      ),
    );
  }

  if (type === "pie") {
    renderPie(svg, rows, xKey, yKeys[0], width, height, options);
    return svg;
  }

  const hasLegend = yKeys.length > 1;
  const pad = { top: options.title ? 34 : 18, right: 20, bottom: hasLegend ? 56 : 38, left: 54 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const seriesValues = yKeys.map((yKey) => rows.map((row) => finiteNumber(row[yKey])));
  const hasAny = seriesValues.some((vals) => vals.some((v) => v !== undefined));

  if (rows.length === 0 || yKeys.length === 0 || !hasAny) {
    svg.append(
      el(
        "text",
        {
          x: width / 2,
          y: height / 2,
          "text-anchor": "middle",
          fill: "currentColor",
          opacity: 0.6,
        },
        "No numeric data to chart",
      ),
    );
    return svg;
  }

  let minY = type === "bar" || type === "area" ? 0 : Infinity;
  let maxY = type === "bar" || type === "area" ? 0 : -Infinity;
  if (stacked && (type === "bar" || type === "area" || type === "line")) {
    for (let r = 0; r < rows.length; r += 1) {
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

  // Horizontal gridlines + Y-axis labels
  const ticks = 4;
  for (let i = 0; i <= ticks; i += 1) {
    const val = minY + (spanY * i) / ticks;
    const py = yToPx(val);
    svg.append(
      el("line", {
        x1: pad.left,
        x2: pad.left + plotW,
        y1: py,
        y2: py,
        stroke: "currentColor",
        "stroke-opacity": 0.14,
      }),
    );
    svg.append(
      el(
        "text",
        {
          x: pad.left - 8,
          y: py + 4,
          "text-anchor": "end",
          fill: "currentColor",
          opacity: 0.72,
        },
        formatTick(val),
      ),
    );
  }

  const count = rows.length;
  const xPos = (index: number): number => {
    if (type === "bar") return pad.left + ((index + 0.5) / count) * plotW;
    if (count === 1) return pad.left + plotW / 2;
    return pad.left + (index / (count - 1)) * plotW;
  };

  // X-axis labels
  const labelStep = Math.max(1, Math.ceil(count / 8));
  rows.forEach((row, idx) => {
    if (idx % labelStep !== 0 && idx !== count - 1) return;
    const raw = labelOf(row[xKey], idx);
    const text = raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
    svg.append(
      el(
        "text",
        {
          x: xPos(idx),
          y: pad.top + plotH + 18,
          "text-anchor": "middle",
          fill: "currentColor",
          opacity: 0.72,
        },
        text,
      ),
    );
  });

  if (type === "bar") {
    const step = plotW / count;
    const groupW = Math.max(3, step * 0.72);
    const baseline = yToPx(0);
    if (stacked) {
      for (let r = 0; r < count; r += 1) {
        let posAcc = 0;
        let negAcc = 0;
        const xLabel = labelOf(rows[r]?.[xKey], r);
        yKeys.forEach((yKey, sIdx) => {
          const val = seriesValues[sIdx]?.[r];
          if (val === undefined) return;
          const start = val >= 0 ? posAcc : negAcc;
          const end = start + val;
          if (val >= 0) posAcc = end;
          else negAcc = end;
          const y1 = yToPx(start);
          const y2 = yToPx(end);
          const rect = el("rect", {
            x: xPos(r) - groupW / 2,
            y: Math.min(y1, y2),
            width: groupW,
            height: Math.max(1, Math.abs(y2 - y1)),
            fill: seriesColor(sIdx, options.color),
            opacity: 0.88,
          });
          rect.append(el("title", {}, `${xLabel} · ${yKey}: ${formatTick(val)}`));
          svg.append(rect);
        });
      }
    } else {
      const barW = Math.max(2, groupW / yKeys.length);
      yKeys.forEach((yKey, sIdx) => {
        const color = seriesColor(sIdx, options.color);
        const vals = seriesValues[sIdx] ?? [];
        vals.forEach((val, r) => {
          if (val === undefined) return;
          const xLabel = labelOf(rows[r]?.[xKey], r);
          const top = Math.min(baseline, yToPx(val));
          const barH = Math.max(1, Math.abs(baseline - yToPx(val)));
          const rect = el("rect", {
            x: xPos(r) - groupW / 2 + sIdx * barW,
            y: top,
            width: Math.max(1, barW - 1),
            height: barH,
            rx: 2,
            fill: color,
            opacity: 0.88,
          });
          rect.append(el("title", {}, `${xLabel} · ${yKey}: ${formatTick(val)}`));
          svg.append(rect);
        });
      });
    }
  } else {
    const baseline = yToPx(Math.max(minY, 0));
    const cumulative = Array.from({ length: count }, () => 0);
    yKeys.forEach((yKey, sIdx) => {
      const color = seriesColor(sIdx, options.color);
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
        const prev = stacked ? (cumulative[r] ?? 0) : 0;
        const next = prev + val;
        if (stacked) cumulative[r] = next;
        coords.push({
          idx: r,
          x: xPos(r),
          y: yToPx(next),
          raw: val,
          base: stacked ? yToPx(prev) : baseline,
        });
      }
      if ((type === "line" || type === "area") && coords.length > 1) {
        if (type === "area") {
          const upper = coords
            .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
            .join(" ");
          const lower = [...coords]
            .reverse()
            .map((pt) => `L${pt.x.toFixed(1)},${pt.base.toFixed(1)}`)
            .join(" ");
          svg.append(el("path", { d: `${upper} ${lower} Z`, fill: color, opacity: 0.22 }));
        }
        const path = coords
          .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          .join(" ");
        svg.append(
          el("path", {
            d: path,
            fill: "none",
            stroke: color,
            "stroke-width": 2,
            "stroke-linejoin": "round",
            "stroke-linecap": "round",
          }),
        );
      }
      coords.forEach((pt) => {
        const xLabel = labelOf(rows[pt.idx]?.[xKey], pt.idx);
        const circle = el("circle", {
          cx: pt.x,
          cy: pt.y,
          r: type === "scatter" ? 4.5 : 3.2,
          fill: color,
        });
        circle.append(el("title", {}, `${xLabel} · ${yKey}: ${formatTick(pt.raw)}`));
        svg.append(circle);
      });
    });
  }

  if (hasLegend) {
    let lx = pad.left;
    const ly = height - 12;
    yKeys.forEach((yKey, sIdx) => {
      svg.append(
        el("rect", {
          x: lx,
          y: ly - 8,
          width: 9,
          height: 9,
          rx: 2,
          fill: seriesColor(sIdx, options.color),
        }),
      );
      svg.append(el("text", { x: lx + 13, y: ly, fill: "currentColor", opacity: 0.82 }, yKey));
      lx += Math.min(140, yKey.length * 7 + 28);
    });
  }

  return svg;
}
