import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import SelectionPill from "./SelectionPill.vue";

describe("SelectionPill", () => {
  it("renders line range alone when cellLabel is omitted and includes cellLabel when provided", () => {
    const inlineOnly = mount(SelectionPill, {
      props: {
        selection: { cell: "c_1", startLine: 14, endLine: 28 },
      },
    });
    const pill = inlineOnly.get('[data-part="selection-pill"]');
    expect(pill.element.tagName).toBe("SPAN");
    expect(pill.text()).toBe("L14–L28");
    expect(pill.attributes("title")).toBeUndefined();
    expect(pill.attributes("data-pinned")).toBeUndefined();
    inlineOnly.unmount();

    const withCell = mount(SelectionPill, {
      props: {
        selection: {
          cell: "c_2",
          startLine: 7,
          endLine: 7,
          text: "\n  const rate = 0.05;\n  return rate;",
        },
        cellLabel: "Cell 2",
      },
    });
    const labeledPill = withCell.get('[data-part="selection-pill"]');
    expect(labeledPill.text()).toBe("Cell 2 · L7");
    expect(labeledPill.attributes("title")).toBe("const rate = 0.05;");
    withCell.unmount();
  });

  it("shows pinned accent styling when pinned is true and respects size variants", () => {
    const wrapper = mount(SelectionPill, {
      props: {
        selection: { cell: "c_1", startLine: 3, endLine: 9 },
        cellLabel: "Cell 1",
        pinned: true,
        size: "xs",
      },
    });

    const pill = wrapper.get('[data-part="selection-pill"]');
    expect(pill.attributes("data-pinned")).toBe("true");
    expect(pill.attributes("data-size")).toBe("xs");
    expect(pill.classes()).toContain("ui:bg-agent-soft");
    wrapper.unmount();
  });

  it("renders as a semantic button and emits select when clickable without removable", async () => {
    const wrapper = mount(SelectionPill, {
      props: {
        selection: { cell: "c_2", startLine: 10, endLine: 12 },
        cellLabel: "Cell 2",
        clickable: true,
      },
    });

    const pill = wrapper.get('[data-part="selection-pill"]');
    expect(pill.element.tagName).toBe("BUTTON");
    expect(pill.attributes("type")).toBe("button");

    await pill.trigger("click");
    expect(wrapper.emitted("select")).toHaveLength(1);
    expect(wrapper.emitted("remove")).toBeUndefined();
    wrapper.unmount();
  });

  it("renders sibling trigger and remove buttons without nesting when both clickable and removable", async () => {
    const wrapper = mount(SelectionPill, {
      props: {
        selection: { cell: "c_2", startLine: 4, endLine: 8 },
        cellLabel: "Cell 2",
        clickable: true,
        removable: true,
      },
    });

    const root = wrapper.get('[data-part="selection-pill"]');
    expect(root.element.tagName).toBe("SPAN");
    expect(root.find("button button").exists()).toBe(false);

    const trigger = wrapper.get('[data-part="selection-pill-trigger"]');
    const remove = wrapper.get('button[aria-label="Remove selection"]');

    await trigger.trigger("click");
    expect(wrapper.emitted("select")).toHaveLength(1);
    expect(wrapper.emitted("remove")).toBeUndefined();

    await remove.trigger("click");
    expect(wrapper.emitted("remove")).toHaveLength(1);
    expect(wrapper.emitted("select")).toHaveLength(1);
    wrapper.unmount();
  });

  it("emits remove when removable without clickable", async () => {
    const wrapper = mount(SelectionPill, {
      props: {
        selection: { cell: "c_1", startLine: 1, endLine: 2 },
        removable: true,
      },
    });

    const remove = wrapper.get('button[aria-label="Remove selection"]');
    await remove.trigger("click");
    expect(wrapper.emitted("remove")).toHaveLength(1);
    expect(wrapper.emitted("select")).toBeUndefined();
    wrapper.unmount();
  });
});
