import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import ContextChip from "./ContextChip.vue";

describe("ContextChip", () => {
  it("renders cell chips with TypeIcon tone, optional detail, and error indicator", () => {
    const wrapper = mount(ContextChip, {
      props: {
        kind: "cell",
        label: "@cell-2",
        detail: "fetchPrices",
        cellType: "server",
        hasError: true,
        title: "Cell 2: fetchPrices",
      },
    });

    const chip = wrapper.get('[data-part="context-chip"]');
    expect(chip.attributes("data-kind")).toBe("cell");
    expect(chip.attributes("data-error")).toBe("true");
    expect(chip.attributes("title")).toBe("Cell 2: fetchPrices");
    expect(chip.classes()).toContain("ui:bg-err-soft");
    expect(chip.text()).toContain("@cell-2");
    expect(chip.text()).toContain("fetchPrices");
    expect(chip.get("svg").classes()).toContain("ui:text-server");
    expect(chip.find('[data-part="context-chip-error-dot"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("renders distinct icons and tones for errors, variable, file, and untyped cell kinds", () => {
    const errorsChip = mount(ContextChip, {
      props: { kind: "errors", label: "@errors" },
    });
    expect(errorsChip.get('[data-part="context-chip"]').attributes("data-kind")).toBe("errors");
    expect(errorsChip.get('[data-part="context-chip"]').classes()).toContain("ui:bg-err-soft");
    expect(errorsChip.get("svg").classes()).toContain("ui:text-err");
    errorsChip.unmount();

    const varChip = mount(ContextChip, {
      props: { kind: "variable", label: "@df", detail: "DataFrame(100)" },
    });
    expect(varChip.get('[data-part="context-chip"]').attributes("data-kind")).toBe("variable");
    expect(varChip.get("svg").classes()).toContain("ui:text-agent");
    varChip.unmount();

    const fileChip = mount(ContextChip, {
      props: { kind: "file", label: "@data.csv", size: "xs" },
    });
    expect(fileChip.get('[data-part="context-chip"]').attributes("data-kind")).toBe("file");
    expect(fileChip.get('[data-part="context-chip"]').attributes("data-size")).toBe("xs");
    expect(fileChip.get("svg").classes()).toContain("ui:text-client");
    fileChip.unmount();

    const fallbackCell = mount(ContextChip, {
      props: { kind: "cell", label: "Cell 5" },
    });
    expect(fallbackCell.get("svg").classes()).toContain("ui:text-muted");
    fallbackCell.unmount();
  });

  it("renders as a semantic button and emits select when clickable", async () => {
    const wrapper = mount(ContextChip, {
      props: {
        kind: "cell",
        label: "Cell 3",
        detail: "+4/-1",
        cellType: "client",
        clickable: true,
      },
    });

    const chip = wrapper.get('[data-part="context-chip"]');
    expect(chip.element.tagName).toBe("BUTTON");
    expect(chip.attributes("type")).toBe("button");
    expect(chip.get("svg").classes()).toContain("ui:text-client");

    await chip.trigger("click");
    expect(wrapper.emitted("select")).toHaveLength(1);
    wrapper.unmount();
  });

  it("renders sibling trigger and remove buttons with label-specific aria-label", async () => {
    const wrapper = mount(ContextChip, {
      props: {
        kind: "cell",
        label: "@cell-2",
        cellType: "markdown",
        clickable: true,
        removable: true,
      },
    });

    const root = wrapper.get('[data-part="context-chip"]');
    expect(root.element.tagName).toBe("SPAN");
    expect(root.find("button button").exists()).toBe(false);
    expect(root.get("svg").classes()).toContain("ui:text-md");

    const trigger = wrapper.get('[data-part="context-chip-trigger"]');
    const remove = wrapper.get('button[aria-label="Remove @cell-2"]');

    await trigger.trigger("click");
    expect(wrapper.emitted("select")).toHaveLength(1);
    expect(wrapper.emitted("remove")).toBeUndefined();

    await remove.trigger("click");
    expect(wrapper.emitted("remove")).toHaveLength(1);
    expect(wrapper.emitted("select")).toHaveLength(1);
    wrapper.unmount();
  });
});
