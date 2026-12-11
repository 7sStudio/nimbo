// Zero-dependency SVG chart renderer for client cells (`display.chart`): bar, line, and scatter charts
// with axes, gridlines, native hover tooltips, and automatic light/dark theme adaptation.

export type ChartType = "bar" | "line" | "scatter";

export type ChartOptions = {
  readonly type?: ChartType;
  readonly x?: string;
  readonly y?: string;
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly color?: string;
};

type Point = { readonly label: string; readonly xNum: number; readonly y: number };

const svgNs = "http://www.w3.org/2000/svg";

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

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function normalizePoints(data: readonly unknown[], options: ChartOptions): Point[] {
  if (data.length === 0) return [];
  const first = asRecord(data[0]);
  if (first === undefined) {
    return data.flatMap((value, index) =>
      typeof value === "number" && Number.isFinite(value)
        ? [{ label: String(index + 1), xNum: index, y: value }]
        : [],
    );
  }
  const keys = Object.keys(first);
  const yKey =
    options.y ?? keys.find((k) => typeof first[k] === "number" && k !== options.x) ?? keys[0];
  const xKey = options.x ?? keys.find((k) => k !== yKey) ?? yKey;
  if (yKey === undefined) return [];
  return data.flatMap((item, index): Point[] => {
    const rec = asRecord(item);
    if (!rec) return [];
    const rawY = rec[yKey];
    const y = typeof rawY === "number" ? rawY : Number(rawY);
    if (!Number.isFinite(y)) return [];
    const rawX = xKey === undefined ? index + 1 : rec[xKey];
    const label =
      typeof rawX === "string" || typeof rawX === "number" || typeof rawX === "boolean"
        ? String(rawX)
        : String(index + 1);
    const xNum = typeof rawX === "number" && Number.isFinite(rawX) ? rawX : index;
    return [{ label, xNum, y }];
  });
}

function formatTick(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/u, "");
}

/** Builds a responsive SVG element for `data` and `options`. */
export function createChart(data: readonly unknown[], options: ChartOptions = {}): SVGSVGElement {
  const type: ChartType = options.type ?? "bar";
  const width = Math.max(240, options.width ?? 640);
  const height = Math.max(160, options.height ?? 300);
  const accent = options.color ?? "var(--nimbo-accent, #2563eb)";
  const points = normalizePoints(data, options);

  const pad = { top: options.title ? 34 : 18, right: 20, bottom: 38, left: 54 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const svg = el("svg", {
    viewBox: `0 0 ${String(width)} ${String(height)}`,
    role: "img",
    "aria-label": options.title ?? `${type} chart`,
    style:
      "display:block;width:100%;max-width:" +
      String(width) +
      "px;height:auto;font-family:var(--nimbo-font,system-ui,sans-serif);font-size:11px;color:var(--nimbo-fg,currentColor);",
  });

  if (options.title) {
    svg.append(
      el(
        "text",
        {
          x: pad.left,
          y: 20,
          fill: "currentColor",
          "font-size": 13,
          "font-weight": 600,
        },
        options.title,
      ),
    );
  }

  if (points.length === 0) {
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

  const ys = points.map((p) => p.y);
  const minY = type === "bar" ? Math.min(0, ...ys) : Math.min(...ys);
  const maxY = type === "bar" ? Math.max(0, ...ys) : Math.max(...ys);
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

  const xPos = (index: number): number => {
    if (type === "bar") return pad.left + ((index + 0.5) / points.length) * plotW;
    if (points.length === 1) return pad.left + plotW / 2;
    return pad.left + (index / (points.length - 1)) * plotW;
  };

  // X-axis labels (sampled cleanly when many points)
  const labelStep = Math.max(1, Math.ceil(points.length / 8));
  points.forEach((pt, idx) => {
    if (idx % labelStep !== 0 && idx !== points.length - 1) return;
    const text = pt.label.length > 14 ? `${pt.label.slice(0, 13)}…` : pt.label;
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
    const step = plotW / points.length;
    const barW = Math.max(2, step * 0.7);
    const baseline = yToPx(0);
    points.forEach((pt, idx) => {
      const top = Math.min(baseline, yToPx(pt.y));
      const barH = Math.max(1, Math.abs(baseline - yToPx(pt.y)));
      const rect = el("rect", {
        x: xPos(idx) - barW / 2,
        y: top,
        width: barW,
        height: barH,
        rx: 2,
        fill: accent,
        opacity: 0.88,
      });
      rect.append(el("title", {}, `${pt.label}: ${formatTick(pt.y)}`));
      svg.append(rect);
    });
  } else {
    if (type === "line" && points.length > 1) {
      const path = points
        .map(
          (pt, idx) => `${idx === 0 ? "M" : "L"}${xPos(idx).toFixed(1)},${yToPx(pt.y).toFixed(1)}`,
        )
        .join(" ");
      svg.append(
        el("path", {
          d: path,
          fill: "none",
          stroke: accent,
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }),
      );
    }
    points.forEach((pt, idx) => {
      const circle = el("circle", {
        cx: xPos(idx),
        cy: yToPx(pt.y),
        r: type === "scatter" ? 4.5 : 3.5,
        fill: accent,
      });
      circle.append(el("title", {}, `${pt.label}: ${formatTick(pt.y)}`));
      svg.append(circle);
    });
  }

  return svg;
}
