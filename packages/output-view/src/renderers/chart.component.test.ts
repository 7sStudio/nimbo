// Component tests for interactive charts (application/vnd.jsnb.chart+json) and 1-click "Chart This" on tables.
import { beforeAll, describe, expect, it } from "vitest";

import { chartMime } from "../model/chartSpec.js";
import { tableMime } from "../model/detect.js";
import { settle } from "../vue/fixtures/mount.js";
import { mountOutput, warmUp } from "../vue/fixtures/outputs.js";

beforeAll(warmUp);

const rows = [
  { month: "Jan", revenue: 120, cost: 80 },
  { month: "Feb", revenue: 165, cost: 95 },
  { month: "Mar", revenue: 190, cost: 110 },
];

describe("ChartRenderer (application/vnd.jsnb.chart+json)", () => {
  it("renders a display.chart output with summary and chart body", async () => {
    const output = {
      kind: "display" as const,
      mime: chartMime,
      data: JSON.stringify({
        type: "bar",
        x: "month",
        y: ["revenue", "cost"],
        title: "Q1",
        rows,
      }),
    };
    const { wrapper } = mountOutput({ output });
    await settle();
    expect(wrapper.get('[data-part="summary-name"]').text()).toBe("Chart");
    expect(wrapper.get('[data-part="chart"]').attributes("data-chart-type")).toBe("bar");
    // In jsdom without canvas 2D context, falls back gracefully to inline SVG.
    expect(wrapper.find('[data-part="chart-fallback"] svg').exists()).toBe(true);
    wrapper.unmount();
  });

  it("shows an error notice on malformed chart JSON", () => {
    const { wrapper } = mountOutput({
      output: { kind: "display", mime: chartMime, data: "{bad" },
    });
    expect(wrapper.get('[data-part="chart-error"]').text()).toContain("Invalid chart payload");
    wrapper.unmount();
  });
});

describe('1-click "Chart This" on tabular outputs', () => {
  it("adds Chart toggle on display.table and switches to interactive chart controls", async () => {
    const { wrapper } = mountOutput({
      output: { kind: "display", mime: tableMime, data: JSON.stringify(rows) },
    });
    const chartBtn = wrapper.get('[data-part="view-chart"]');
    expect(chartBtn.text()).toBe("Chart");
    expect(chartBtn.attributes("aria-pressed")).toBe("false");
    expect(wrapper.find('[role="grid"]').exists()).toBe(true);

    // Click Chart -> switches body to ChartView with slim control bar
    await chartBtn.trigger("click");
    await settle();
    expect(chartBtn.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find('[role="grid"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="chart-controls"]').exists()).toBe(true);
    expect(wrapper.get('[data-part="chart"]').attributes("data-chart-type")).toBe("bar");

    // Switch chart type to Line, then Pie
    await wrapper.get('[data-part="chart-type-btn"][data-type="line"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-part="chart"]').attributes("data-chart-type")).toBe("line");

    // Stacked toggle is present when multi-series (revenue + cost)
    const stackedBtn = wrapper.get('[data-part="chart-stacked"]');
    expect(stackedBtn.attributes("aria-pressed")).toBe("false");
    await stackedBtn.trigger("click");
    await settle();
    expect(stackedBtn.attributes("aria-pressed")).toBe("true");

    // Change Y selector to single column ("revenue") -> Stacked toggle hides
    const ySelect = wrapper.get('[data-part="chart-y"]');
    await ySelect.setValue("revenue");
    await settle();
    expect(wrapper.find('[data-part="chart-stacked"]').exists()).toBe(false);

    // Switch to Pie
    await wrapper.get('[data-part="chart-type-btn"][data-type="pie"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-part="chart"]').attributes("data-chart-type")).toBe("pie");

    // Clicking Grid segment exits chart mode back to table
    const gridSegment = wrapper
      .findAll('[data-part="segment"]')
      .find((segment) => segment.text() === "Grid");
    await gridSegment?.trigger("click");
    await settle();
    expect(chartBtn.attributes("aria-pressed")).toBe("false");
    expect(wrapper.find('[role="grid"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("shows Chart toggle on value arrays with numeric columns, hides on non-numeric or objects", () => {
    const numeric = mountOutput({
      output: { kind: "value", json: rows, repr: "", truncated: false },
    });
    expect(numeric.wrapper.find('[data-part="view-chart"]').exists()).toBe(true);
    numeric.wrapper.unmount();

    const textOnly = mountOutput({
      output: {
        kind: "value",
        json: [
          { name: "Alice", role: "Eng" },
          { name: "Bob", role: "Design" },
        ],
        repr: "",
        truncated: false,
      },
    });
    expect(textOnly.wrapper.find('[data-part="view-chart"]').exists()).toBe(false);
    textOnly.wrapper.unmount();

    const plainObject = mountOutput({
      output: { kind: "value", json: { total: 42 }, repr: "", truncated: false },
    });
    expect(plainObject.wrapper.find('[data-part="view-chart"]').exists()).toBe(false);
    plainObject.wrapper.unmount();
  });
});
