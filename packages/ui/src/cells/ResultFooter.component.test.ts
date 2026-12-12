import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { h, nextTick } from "vue";

import Tooltip from "../primitives/tooltip/Tooltip.vue";
import TooltipContent from "../primitives/tooltip/TooltipContent.vue";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import TooltipTrigger from "../primitives/tooltip/TooltipTrigger.vue";
import ResultFooter from "./ResultFooter.vue";

let host: HTMLDivElement | undefined;

beforeEach(() => {
  host = document.createElement("div");
  host.className = "jsnb-ui";
  document.body.append(host);
});

afterEach(() => {
  host?.remove();
  host = undefined;
});

function mountFooter(expanded: boolean, sevenLines = true) {
  const emitted: [string, Record<string, unknown> | undefined][] = [];
  const wrapper = mount({
    render: () =>
      h(TooltipProvider, null, {
        default: () =>
          h(ResultFooter, {
            lines: { first: 1, last: 7, total: 42, cut: !expanded },
            expanded,
            sevenLines,
            mac: true,
            onCommand: (id: string, args?: Record<string, unknown>) => {
              emitted.push([id, args]);
            },
          }),
      }),
  });
  return { wrapper, emitted };
}

describe("ResultFooter", () => {
  it("renders Pin, Expand, and Fold as icon-only buttons with labels and dispatches commands", async () => {
    const { wrapper, emitted } = mountFooter(false);
    const pin = wrapper.get('[data-testid="pin-result"]');
    const height = wrapper.get('[data-testid="result-height"]');
    const fold = wrapper.get('[data-testid="fold-result"]');

    expect(pin.text()).toBe("");
    expect(pin.attributes("aria-label")).toBe("Pin to inspector");
    expect(height.text()).toBe("");
    expect(height.attributes("aria-label")).toBe("Expand");
    expect(fold.text()).toBe("");
    expect(fold.attributes("aria-label")).toBe("Fold Result");

    await pin.trigger("click");
    await height.trigger("click");
    await fold.trigger("click");

    expect(emitted).toEqual([
      ["ui.cell.pin", undefined],
      ["cell.update", { meta: { outputHeight: "fit" } }],
      ["ui.cell.toggleOutputs", undefined],
    ]);
    wrapper.unmount();
  });

  it("switches Expand to Cap height when expanded and hides Fold", async () => {
    const { wrapper, emitted } = mountFooter(true, true);
    const height = wrapper.get('[data-testid="result-height"]');
    expect(height.attributes("aria-label")).toBe("Cap at 7 lines");
    expect(wrapper.find('[data-testid="fold-result"]').exists()).toBe(false);

    await height.trigger("click");
    expect(emitted).toEqual([["cell.update", { meta: { outputHeight: "capped" } }]]);
    wrapper.unmount();
  });
});

describe("TooltipContent", () => {
  it("renders a rectangular tooltip without any arrow pointer element", async () => {
    const wrapper = mount(
      {
        render: () =>
          h(TooltipProvider, null, {
            default: () =>
              h(
                Tooltip,
                { defaultOpen: true },
                {
                  default: () => [
                    h(TooltipTrigger, { asChild: true }, { default: () => h("button", "Trigger") }),
                    h(
                      TooltipContent,
                      { forceMount: true },
                      { default: () => "Plain rectangle tip" },
                    ),
                  ],
                },
              ),
          }),
      },
      { attachTo: document.body },
    );
    await nextTick();
    await nextTick();
    const tip = document.body.querySelector('[data-slot="tooltip-content"]');
    expect(tip?.textContent).toContain("Plain rectangle tip");
    expect(tip?.querySelector("svg")).toBeNull();
    wrapper.unmount();
  });
});
