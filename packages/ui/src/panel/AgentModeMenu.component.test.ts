import type { AgentAccess, AgentMode } from "@jsnb/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import AgentModeMenu from "./AgentModeMenu.vue";

const uiRoot = document.createElement("div");
uiRoot.className = "jsnb-ui";
beforeEach(() => {
  document.body.append(uiRoot);
});
afterEach(() => {
  uiRoot.remove();
});

type Props = {
  readonly mode?: AgentMode;
  readonly access?: AgentAccess;
  readonly needsShell?: boolean;
  readonly canConnect?: boolean;
};

async function openMenu(props: Props = {}) {
  const wrapper = mount(AgentModeMenu, {
    props: { mode: "agent", access: "notebook", ...props },
    attachTo: uiRoot,
  });
  const trigger = wrapper.get('[data-part="agent-mode-trigger"]');
  await trigger.trigger("keydown", { key: "Enter" });
  await flushPromises();
  const item = (part: string) => document.querySelector<HTMLElement>(`[data-part="${part}"]`);
  return { wrapper, trigger, item };
}

describe("AgentModeMenu", () => {
  it("picks a mode and an access, one short line each", async () => {
    const { wrapper, trigger, item } = await openMenu();
    expect(trigger.text()).toBe("Agent");
    expect(item("agent-mode-ask")?.textContent).toMatch(/^\s*Ask\s*read-only\s*$/u);
    item("agent-mode-ask")?.click();
    expect(wrapper.emitted("update:mode")).toEqual([["ask"]]);
    wrapper.unmount();

    const again = await openMenu();
    again.item("agent-access-full")?.click();
    expect(again.wrapper.emitted("update:access")).toEqual([["full"]]);
    again.wrapper.unmount();
  });

  it("shows Full Auto on the trigger, and calls no mode read-only with it", async () => {
    const { wrapper, trigger, item } = await openMenu({ mode: "ask", access: "full" });
    expect(trigger.classes()).toContain("ui:text-warn-text");
    expect(trigger.attributes("aria-label")).toBe("Mode: Ask, Full Auto");
    expect(item("agent-mode-ask")?.textContent).not.toContain("read-only");
    wrapper.unmount();
  });

  it("does not claim to keep an agent without MCP to the notebook, and offers to connect it", async () => {
    const { wrapper, item } = await openMenu({ needsShell: true, canConnect: true });
    expect(item("agent-access-notebook")?.dataset.disabled).toBeDefined();
    expect(item("agent-access-workspace")?.getAttribute("aria-checked")).toBe("true");
    item("agent-install-mcp")?.click();
    expect(wrapper.emitted("connect")).toHaveLength(1);
    wrapper.unmount();
  });
});
