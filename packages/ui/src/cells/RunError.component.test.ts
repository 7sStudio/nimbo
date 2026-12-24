// RunError's 1-click "Fix with Agent" action: visible only when writable and an agent provider is available,
// disabled while an agent run is active, and emits `fixWithAgent` on click.
import type { ErrorInfo } from "@jsnb/core";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import RunError from "./RunError.vue";

const sampleError: ErrorInfo = {
  name: "ReferenceError",
  message: "foo is not defined",
  frames: [{ file: "cell.ts", line: 1, col: 1 }],
  raw: "ReferenceError: foo is not defined",
};

const baseProps = {
  cell: "c_abc123",
  error: sampleError,
  source: "foo()",
  line: 1,
  col: null,
  inClient: null,
  off: false,
};

/** The error of a run under its cell, in the page's tooltips. */
const mountError = (props: typeof baseProps & { canFix: boolean; agentBusy?: boolean }) => {
  const wrapper = mount({ render: () => h(TooltipProvider, {}, () => h(RunError, props)) });
  return Object.assign(wrapper, { error: wrapper.getComponent(RunError) });
};

describe("RunError Fix with Agent", () => {
  it("renders the button when writable and a provider is available, and emits on click", async () => {
    const wrapper = mountError({ ...baseProps, canFix: true, agentBusy: false });
    const button = wrapper.find('[data-part="fix-with-agent"]');
    expect(button.exists()).toBe(true);
    expect(button.text()).toContain("Fix with Agent");
    expect(button.attributes("disabled")).toBeUndefined();
    await button.trigger("click");
    expect(wrapper.error.emitted("fixWithAgent")).toHaveLength(1);
    wrapper.unmount();
  });

  it("hides the button when read-only or when no provider is available", () => {
    const readOnly = mountError({ ...baseProps, off: true, canFix: true });
    expect(readOnly.find('[data-part="fix-with-agent"]').exists()).toBe(false);
    readOnly.unmount();

    const noProvider = mountError({ ...baseProps, off: false, canFix: false });
    expect(noProvider.find('[data-part="fix-with-agent"]').exists()).toBe(false);
    noProvider.unmount();
  });

  it("disables the button while an agent run is busy", () => {
    const wrapper = mountError({ ...baseProps, canFix: true, agentBusy: true });
    const button = wrapper.find('[data-part="fix-with-agent"]');
    expect(button.exists()).toBe(true);
    expect(button.attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });
});
