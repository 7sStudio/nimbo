// Tests chartSpec.ts: payload parsing, column inference, ECharts option building, offline SVG fallback,
// tabular chartability detection, and HTML export integration.
import { describe, expect, it } from "vitest";

import {
  buildEChartsOption,
  canChartTabular,
  chartMime,
  parseChartPayload,
  renderChartSvg,
  resolveChartSpec,
  tabularChartPayload,
} from "./chartSpec.js";
import { detect, isRenderedMime } from "./detect.js";
import { toHTML } from "./html.js";
import { summarize } from "./summary.js";

const salesRows = [
  { month: "Jan", revenue: 120, cost: 80 },
  { month: "Feb", revenue: 165, cost: 95 },
  { month: "Mar", revenue: 190, cost: 110 },
];

describe("chart payload parsing and inference", () => {
  it("parses valid chart payloads and rejects malformed ones", () => {
    const valid = parseChartPayload(
      JSON.stringify({
        type: "area",
        x: "month",
        y: ["revenue", "cost"],
        stacked: true,
        title: "Q1 Financials",
        height: 360,
        rows: salesRows,
      }),
    );
    expect(valid).toEqual({
      type: "area",
      x: "month",
      y: ["revenue", "cost"],
      stacked: true,
      title: "Q1 Financials",
      height: 360,
      rows: salesRows,
    });
    expect(parseChartPayload("not json")).toBeUndefined();
    expect(parseChartPayload("{}")).toBeUndefined();
  });

  it("auto-detects string/date X column and multi-series numeric Y columns", () => {
    const spec = resolveChartSpec({ rows: salesRows });
    expect(spec.type).toBe("bar");
    expect(spec.x).toBe("month");
    expect(spec.y).toEqual(["revenue", "cost"]);
    expect(spec.numericColumns).toEqual(["revenue", "cost"]);

    const dateSpec = resolveChartSpec({
      rows: [
        { day: "2026-01-01", visits: 10, signups: 2 },
        { day: "2026-01-02", visits: 25, signups: 5 },
      ],
    });
    expect(dateSpec.x).toBe("day");
    expect(dateSpec.y).toEqual(["visits", "signups"]);
  });

  it("normalizes plain numeric arrays and clamps chart height", () => {
    const spec = resolveChartSpec({ rows: [10, 20, 30], height: 9999 });
    expect(spec.x).toBe("index");
    expect(spec.y).toEqual(["value"]);
    expect(spec.height).toBe(720);
  });

  it("detects chartable tabular data only when >= 1 numeric column exists", () => {
    expect(canChartTabular(salesRows)).toBe(true);
    expect(tabularChartPayload(salesRows)?.rows).toHaveLength(3);
    expect(canChartTabular([{ name: "Alice" }, { name: "Bob" }])).toBe(false);
    expect(canChartTabular([1, 2, 3])).toBe(false);
    expect(tabularChartPayload([1, 2, 3])).toBeUndefined();
    expect(canChartTabular({ a: 1 })).toBe(false);
    expect(canChartTabular([])).toBe(false);
  });
});

describe("ECharts option builder", () => {
  it("guards inside dataZoom against accidental mouse-wheel page scroll hijack on >24 rows", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ x: `item-${String(i)}`, y: i + 1 }));
    const opt = buildEChartsOption(resolveChartSpec({ type: "bar", rows: many }));
    expect(opt.dataZoom).toEqual([{ type: "inside", xAxisIndex: 0, zoomOnMouseWheel: "shift" }]);
  });
  it("builds bar, line, area, scatter, and pie options with theme tokens and stacking", () => {
    const bar = buildEChartsOption(
      resolveChartSpec({ type: "bar", stacked: true, title: "Sales", rows: salesRows }),
    );
    expect(bar.series).toMatchObject([
      { name: "revenue", type: "bar", stack: "total", data: [120, 165, 190] },
      { name: "cost", type: "bar", stack: "total", data: [80, 95, 110] },
    ]);
    expect(bar.legend).toMatchObject({ show: true });

    const area = buildEChartsOption(
      resolveChartSpec({ type: "area", stacked: true, rows: salesRows }),
    );
    expect(area.series).toMatchObject([
      { name: "revenue", type: "line", stack: "total", areaStyle: { opacity: 0.45 } },
      { name: "cost", type: "line", stack: "total", areaStyle: { opacity: 0.45 } },
    ]);

    const scatter = buildEChartsOption(
      resolveChartSpec({
        type: "scatter",
        x: "cost",
        y: "revenue",
        rows: salesRows,
      }),
    );
    expect(scatter.xAxis).toMatchObject({ type: "value", name: "cost" });
    expect(scatter.series).toMatchObject([
      {
        name: "revenue",
        type: "scatter",
        data: [
          [80, 120],
          [95, 165],
          [110, 190],
        ],
      },
    ]);

    const pie = buildEChartsOption(
      resolveChartSpec({ type: "pie", x: "month", y: "revenue", rows: salesRows }),
    );
    expect(pie.series).toMatchObject([
      {
        name: "revenue",
        type: "pie",
        data: [
          { name: "Jan", value: 120 },
          { name: "Feb", value: 165 },
          { name: "Mar", value: 190 },
        ],
      },
    ]);
  });
});

describe("SVG fallback, detect, summarize, and HTML export", () => {
  it("renders offline SVG for bar, line, area, scatter, and pie", () => {
    for (const type of ["bar", "line", "area", "scatter", "pie"] as const) {
      const svg = renderChartSvg(
        resolveChartSpec({
          type,
          stacked: type === "bar" || type === "area",
          title: "<Q1>",
          rows: salesRows,
        }),
      );
      expect(svg).toContain("<svg ");
      expect(svg).toContain("&lt;Q1&gt;");
      expect(svg).toContain("<title>");
      expect(svg).not.toContain("font-size:11px");
      expect(svg).toContain("font-size:0.6875rem");
    }
  });

  it("integrates with detect, summarize, and standalone toHTML export", () => {
    const output = {
      kind: "display" as const,
      mime: chartMime,
      data: JSON.stringify({ type: "line", title: "Growth", rows: salesRows }),
    };
    expect(isRenderedMime(chartMime)).toBe(true);
    expect(detect(output)).toBe("display");
    expect(summarize(output)).toEqual({
      name: "Chart",
      parts: ["line", "3 rows"],
      truncated: false,
    });
    const html = toHTML(output);
    expect(html).toContain('<div class="jsnb-chart"><svg');
    expect(html).toContain("Growth");
  });
});
