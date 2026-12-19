import type { AgentMode, AgentProviderId, AgentScope, AgentToolMode } from "@jsnb/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineComponent, nextTick, ref } from "vue";

import AgentModeMenu from "./AgentModeMenu.vue";

type MenuProvider = {
  readonly id: AgentProviderId;
  readonly name: string;
  readonly kind: "cli" | "http";
  readonly mcpConfigured?: boolean;
};

type MenuModel = {
  readonly id: string;
  readonly label: string;
};

let uiRoot: HTMLDivElement | null = null;

beforeEach(() => {
  uiRoot = document.createElement("div");
  uiRoot.className = "jsnb-ui";
  document.body.append(uiRoot);
});

afterEach(() => {
  uiRoot?.remove();
  uiRoot = null;
});

function mountMenu(initial?: {
  mode?: AgentMode;
  scope?: AgentScope;
  tools?: AgentToolMode;
  providers?: readonly MenuProvider[];
  provider?: AgentProviderId | null;
  models?: readonly MenuModel[];
  model?: string | null;
  efforts?: readonly string[];
  effort?: string | null;
  mcpConnected?: boolean;
  isCliFallback?: boolean;
  canAutoInstallMcp?: boolean;
}) {
  const mode = ref<AgentMode>(initial?.mode ?? "agent");
  const scope = ref<AgentScope>(initial?.scope ?? "notebook");
  const tools = ref<AgentToolMode>(initial?.tools ?? "core");
  const provider = ref<AgentProviderId | null>(initial?.provider ?? null);
  const model = ref<string | null>(initial?.model ?? null);
  const effort = ref<string | null>(initial?.effort ?? null);
  let mcpClicks = 0;

  const Host = defineComponent({
    components: { AgentModeMenu },
    setup() {
      return {
        mode,
        scope,
        tools,
        provider,
        model,
        effort,
        providers: initial?.providers ?? [],
        models: initial?.models ?? [],
        efforts: initial?.efforts ?? [],
        mcpConnected: initial?.mcpConnected ?? true,
        isCliFallback: initial?.isCliFallback ?? false,
        canAutoInstallMcp: initial?.canAutoInstallMcp ?? false,
        onInstallMcp: () => {
          mcpClicks += 1;
        },
      };
    },
    template: `
      <AgentModeMenu
        v-model:mode="mode"
        v-model:scope="scope"
        v-model:tools="tools"
        v-model:provider="provider"
        v-model:model="model"
        v-model:effort="effort"
        :providers="providers"
        :models="models"
        :efforts="efforts"
        :mcp-connected="mcpConnected"
        :is-cli-fallback="isCliFallback"
        :can-auto-install-mcp="canAutoInstallMcp"
        @install-mcp="onInstallMcp"
      />
    `,
  });

  const wrapper = mount(Host, { attachTo: uiRoot ?? document.body });
  return { wrapper, mode, scope, tools, provider, model, effort, getMcpClicks: () => mcpClicks };
}

describe("AgentModeMenu", () => {
  it("renders compact trigger text and appropriate visual tints for Agent, elevated, Plan, and Ask states", async () => {
    const { wrapper, mode, scope, tools } = mountMenu();
    const trigger = wrapper.get('[data-part="agent-mode-trigger"]');

    expect(trigger.text()).toContain("Agent · Notebook · Safe");
    expect(trigger.classes()).not.toContain("ui:bg-warn-soft");
    expect(trigger.classes()).not.toContain("ui:bg-client-soft");

    // Full tools in Agent mode -> subtle warning tint
    tools.value = "all";
    await nextTick();
    expect(trigger.text()).toContain("Agent · Notebook · Full");
    expect(trigger.classes()).toContain("ui:bg-warn-soft");
    expect(trigger.classes()).toContain("ui:border-warn/40");
    expect(trigger.classes()).toContain("ui:text-warn-text");

    // Workspace scope with safe tools -> warning tint
    tools.value = "core";
    scope.value = "workspace";
    await nextTick();
    expect(trigger.text()).toContain("Agent · Workspace · Safe");
    expect(trigger.classes()).toContain("ui:bg-warn-soft");

    // Plan mode -> cool read-only tint even if workspace/full tools are set
    mode.value = "plan";
    await nextTick();
    expect(trigger.text()).toContain("Plan · Read-only");
    expect(trigger.classes()).toContain("ui:bg-client-soft");
    expect(trigger.classes()).not.toContain("ui:bg-warn-soft");

    // Ask mode -> cool read-only tint
    mode.value = "ask";
    await nextTick();
    expect(trigger.text()).toContain("Ask · Read-only");
    expect(trigger.classes()).toContain("ui:bg-client-soft");

    wrapper.unmount();
  });

  it("opens the radio popover, stays open across multi-group selections, and closes on Escape", async () => {
    const { wrapper, mode, scope, tools } = mountMenu({ mcpConnected: true });
    const trigger = wrapper.get('[data-part="agent-mode-trigger"]');

    await trigger.trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    const popover = document.body.querySelector<HTMLElement>('[data-part="agent-mode-popover"]');
    expect(popover).not.toBeNull();
    expect(popover?.getAttribute("data-overlay")).toBe("menu");
    expect(popover?.textContent).toContain("Shift Tab");
    expect(
      document.body.querySelector('[data-part="agent-scope-mcp-badge"]')?.textContent.trim(),
    ).toBe("MCP");

    const planRadio = document.body.querySelector<HTMLElement>('[data-part="agent-mode-plan"]');
    const workspaceRadio = document.body.querySelector<HTMLElement>(
      '[data-part="agent-scope-workspace"]',
    );
    const fullToolsRadio = document.body.querySelector<HTMLElement>(
      '[data-part="agent-tools-all"]',
    );

    expect(planRadio?.getAttribute("role")).toBe("menuitemradio");
    expect(workspaceRadio?.getAttribute("role")).toBe("menuitemradio");
    expect(fullToolsRadio?.getAttribute("role")).toBe("menuitemradio");

    // Selecting across all three radio groups keeps the popover open (@select.prevent).
    planRadio?.click();
    await nextTick();
    expect(mode.value).toBe("plan");
    expect(document.body.querySelector('[data-part="agent-mode-popover"]')).not.toBeNull();

    workspaceRadio?.click();
    await nextTick();
    expect(scope.value).toBe("workspace");
    expect(document.body.querySelector('[data-part="agent-mode-popover"]')).not.toBeNull();

    fullToolsRadio?.click();
    await nextTick();
    expect(tools.value).toBe("all");
    expect(document.body.querySelector('[data-part="agent-mode-popover"]')).not.toBeNull();

    // Escape closes the menu cleanly.
    popover?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    await nextTick();
    expect(document.body.querySelector('[data-part="agent-mode-popover"]')).toBeNull();

    wrapper.unmount();
  });

  it("renders unified 2-level Engine & model submenus (Provider, Model, Effort) with section explanations and checkmarks", async () => {
    const { wrapper } = mountMenu({
      provider: "claude",
      model: "sonnet",
      effort: "high",
      providers: [
        { id: "claude", name: "Claude Code", kind: "cli", mcpConfigured: true },
        { id: "codex", name: "Codex", kind: "cli", mcpConfigured: false },
      ],
      models: [
        { id: "sonnet", label: "Sonnet" },
        { id: "opus", label: "Opus" },
      ],
      efforts: ["low", "medium", "high"],
      mcpConnected: true,
    });

    const trigger = wrapper.get('[data-part="agent-mode-trigger"]');
    expect(trigger.text()).toContain("Agent · Claude Code · Sonnet");

    await trigger.trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    const popover = document.body.querySelector<HTMLElement>('[data-part="agent-mode-popover"]');
    expect(popover?.textContent).toContain("How the agent acts on this notebook");
    expect(popover?.textContent).toContain("CLI or API provider, model, and reasoning depth");
    expect(popover?.textContent).toContain("Where the agent may read files or run commands");
    expect(popover?.textContent).toContain("Which notebook commands the agent can invoke");

    const providerSub = document.body.querySelector<HTMLElement>(
      '[data-part="agent-provider-subtrigger"]',
    );
    const modelSub = document.body.querySelector<HTMLElement>(
      '[data-part="agent-model-subtrigger"]',
    );
    const effortSub = document.body.querySelector<HTMLElement>(
      '[data-part="agent-effort-subtrigger"]',
    );
    expect(providerSub?.textContent).toContain("Claude Code");
    expect(modelSub?.textContent).toContain("Sonnet");
    expect(effortSub?.textContent).toContain("High");

    wrapper.unmount();
  });

  it("renders inline Connect Nimbo MCP action inside the popover for CLI fallback providers", async () => {
    const { wrapper, getMcpClicks } = mountMenu({
      mcpConnected: false,
      isCliFallback: true,
      canAutoInstallMcp: true,
    });

    await wrapper.get('[data-part="agent-mode-trigger"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    await nextTick();

    const installBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-part="agent-install-mcp"]',
    );
    expect(installBtn).not.toBeNull();
    installBtn?.click();
    await nextTick();
    expect(getMcpClicks()).toBe(1);

    wrapper.unmount();
  });
});
