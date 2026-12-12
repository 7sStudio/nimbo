// Component tests for AgentView: single-row ViewHead controls, dynamic per-model Effort picker,
// / slash-command popup (/effort, /model, /fix, /explain, /new, /run), and collapsible finished steps.
import type { AgentModelInfo, AgentProviderInfo, AgentTurn, Execution } from "@jsnb/core";
import { emptyAgentState } from "@jsnb/core";
import { flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { cellOf, mountPanel, showNotebook } from "../fixtures/panels.js";
import { useAgentStore } from "../store/agent.js";
import { useUiStore } from "../store/ui.js";
import AgentView from "./AgentView.vue";

const claudeProvider: AgentProviderInfo = {
  id: "claude",
  name: "Claude Code",
  kind: "cli",
  available: true,
  transport: "mcp",
  mcpConfigured: true,
};

const claudeModels: readonly AgentModelInfo[] = [
  {
    id: "sonnet",
    label: "Claude Sonnet",
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "opus",
    label: "Claude Opus",
    efforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "sonnet-fast",
    label: "Claude Sonnet Fast",
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "haiku",
    label: "Claude Haiku",
  },
];

function makeTurn(patch: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id: "turn_1",
    prompt: "Check the dataset",
    provider: "claude",
    model: "sonnet",
    effort: "high",
    scope: "notebook",
    status: "ok",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:02.000Z",
    steps: [
      { id: "s1", tool: "cell.read", summary: "Read cell 1", cell: "c_1", status: "ok" },
      { id: "s2", tool: "cell.edit", summary: "Edit cell 1", cell: "c_1", status: "ok" },
      { id: "s3", tool: "cell.run", summary: "Run cell 1", cell: "c_1", status: "ok" },
    ],
    text: "Updated and verified cell 1.",
    ...patch,
  };
}

function setupAgentPanel(options?: {
  readonly turns?: readonly AgentTurn[];
  readonly running?: boolean;
  readonly selectedModel?: string | null;
  readonly cells?: readonly ReturnType<typeof cellOf>[];
  readonly executions?: readonly Execution[];
}) {
  const notebook = showNotebook(
    options?.cells ?? [cellOf("c_1", "const a = 1;"), cellOf("c_2", "const b = a + 1;")],
    options?.executions ?? [],
    true,
  );
  notebook.setAgentState({
    ...emptyAgentState,
    running: options?.running ?? false,
    turns: options?.turns ?? [],
  });

  const agent = useAgentStore();
  agent.providers = [claudeProvider];
  agent.selectedProvider = "claude";
  agent.modelsByProvider = { claude: claudeModels };
  agent.selectedModel = options?.selectedModel ?? null;

  const mounted = mountPanel(AgentView);
  return { ...mounted, agent, notebook, ui: useUiStore() };
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

describe("AgentView header", () => {
  it("renders a single ViewHead row with Settings and conditional New conversation buttons and no duplicate Chat strip", async () => {
    const { wrapper, calls, notebook } = setupAgentPanel({ turns: [] });
    await flushPromises();

    const headers = wrapper.findAll("header");
    expect(headers).toHaveLength(1);
    expect(wrapper.get("#side-title").text()).toBe("Agent");
    // No redundant second header strip labeled "Chat".
    expect(wrapper.text()).not.toContain("Chat");

    // Settings button lives inside ViewHead's header; Reset is hidden with 0 turns.
    const header = headers[0];
    expect(header?.find('[data-part="agent-settings"]').exists()).toBe(true);
    expect(header?.find('[data-part="agent-reset"]').exists()).toBe(false);

    await wrapper.get('[data-part="agent-settings"]').trigger("click");
    expect(calls).toContainEqual(["ui.settings.open", { query: "agent" }]);

    // Once a finished turn exists, New conversation button appears inside the same header.
    notebook.setAgentState({
      ...emptyAgentState,
      running: false,
      turns: [makeTurn()],
    });
    await nextTick();
    expect(header?.find('[data-part="agent-reset"]').exists()).toBe(true);
  });
});

describe("AgentView dynamic effort picker", () => {
  it("shows, updates, preserves/resets, and hides the Effort select per selected model", async () => {
    const { wrapper, agent } = setupAgentPanel({ selectedModel: null });
    await flushPromises();

    // Ambiguous Default across multiple models: no effort select shown.
    expect(wrapper.find('[data-part="agent-effort-select"]').exists()).toBe(false);
    expect(agent.selectedEffort).toBeNull();

    // Select sonnet -> effort select appears with Low, Medium, High, defaulting to Medium.
    await wrapper.get('[data-part="agent-model-select"]').setValue("sonnet");
    await nextTick();
    const effortSelect = wrapper.get('[data-part="agent-effort-select"]');
    expect(effortSelect.findAll("option").map((o) => o.text())).toEqual(["Low", "Medium", "High"]);
    expect(agent.selectedEffort).toBe("medium");

    // Change effort to high.
    await effortSelect.setValue("high");
    await nextTick();
    expect(agent.selectedEffort).toBe("high");

    // Switch to opus (supports max) -> keeps valid "high", then allows selecting "max".
    await wrapper.get('[data-part="agent-model-select"]').setValue("opus");
    await nextTick();
    expect(agent.selectedEffort).toBe("high");
    expect(
      wrapper
        .get('[data-part="agent-effort-select"]')
        .findAll("option")
        .map((o) => o.text()),
    ).toEqual(["Low", "Medium", "High", "Max"]);

    await wrapper.get('[data-part="agent-effort-select"]').setValue("max");
    await nextTick();
    expect(agent.selectedEffort).toBe("max");

    // Switch to sonnet-fast (no "max" effort, no prior saved choice) -> resets to its defaultEffort ("medium").
    await wrapper.get('[data-part="agent-model-select"]').setValue("sonnet-fast");
    await nextTick();
    expect(agent.selectedEffort).toBe("medium");

    // Switch to haiku (no efforts supported) -> hides effort select and clears selectedEffort.
    await wrapper.get('[data-part="agent-model-select"]').setValue("haiku");
    await nextTick();
    expect(wrapper.find('[data-part="agent-effort-select"]').exists()).toBe(false);
    expect(agent.selectedEffort).toBeNull();
  });

  it("displays the turn effort badge alongside the model when present", async () => {
    const { wrapper } = setupAgentPanel({ turns: [makeTurn({ effort: "max" })] });
    await flushPromises();

    expect(wrapper.get('[data-part="agent-turn-effort"]').text()).toBe("Max");
  });
});

describe("AgentView slash command menu", () => {
  it("opens on / with commands, supports /effort, /new, /model, /explain, and closes on Escape", async () => {
    const { wrapper, agent, ui } = setupAgentPanel({ selectedModel: "opus" });
    await flushPromises();

    const textarea = wrapper.get<HTMLTextAreaElement>('[data-part="agent-prompt-input"]');
    expect(textarea.attributes("placeholder")).toBe("Ask Nimbo Agent… (/ commands, @ mentions)");

    // Typing "/" opens the slash menu with effort levels and commands.
    await textarea.setValue("/");
    await nextTick();
    expect(wrapper.find('[data-part="agent-slash-menu"]').exists()).toBe(true);
    const commands = wrapper
      .findAll('[data-part="agent-slash-option"]')
      .map((el) => el.attributes("data-command"));
    expect(commands).toContain("/effort high");
    expect(commands).toContain("/effort max");
    expect(commands).toContain("/model");
    expect(commands).toContain("/fix");
    expect(commands).toContain("/explain");
    expect(commands).toContain("/run");
    expect(commands).toContain("/new");

    // Escape dismisses the menu.
    await textarea.trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(wrapper.find('[data-part="agent-slash-menu"]').exists()).toBe(false);

    // Filter "/effort m" -> selects /effort medium via Enter.
    await textarea.setValue("/effort m");
    await nextTick();
    const filtered = wrapper
      .findAll('[data-part="agent-slash-option"]')
      .map((el) => el.attributes("data-command"));
    expect(filtered).toEqual(["/effort medium", "/effort max"]);

    await textarea.trigger("keydown", { key: "ArrowDown" });
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(agent.selectedEffort).toBe("max");
    expect(textarea.element.value).toBe("");
    expect(wrapper.get('[data-part="agent-slash-notice"]').text()).toContain("Max");

    // "/new" resets conversation and clears input.
    const resetSpy = vi.spyOn(agent, "reset").mockResolvedValue();
    await textarea.setValue("/new");
    await nextTick();
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(textarea.element.value).toBe("");

    // "/model" focuses the model selector.
    await textarea.setValue("/model");
    await nextTick();
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-part="agent-model-select"]').element);

    // "/explain" attaches the selected cell and fills the explain prompt.
    ui.select("c_1");
    await textarea.setValue("/explain");
    await nextTick();
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(wrapper.findAll('[data-part="agent-mention-chip"]').map((c) => c.text())).toContain(
      "@cell-1",
    );
    expect(textarea.element.value).toContain("@cell-1");
    expect(textarea.element.value.toLowerCase()).toContain("explain");
  });

  it("handles /fix by attaching the last failing cell and error or informing cleanly when none fail", async () => {
    const clean = setupAgentPanel();
    await flushPromises();
    const cleanInput = clean.wrapper.get<HTMLTextAreaElement>('[data-part="agent-prompt-input"]');
    await cleanInput.setValue("/fix");
    await nextTick();
    await cleanInput.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(cleanInput.element.value).toBe("");
    expect(clean.wrapper.get('[data-part="agent-slash-notice"]').text()).toContain(
      "No failing cells",
    );
    clean.wrapper.unmount();

    setActivePinia(createPinia());
    const failingExecution: Execution = {
      id: "exec_1",
      cell: "c_2",
      status: "error",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      outputs: [],
      error: {
        name: "ReferenceError",
        message: "missingVar is not defined",
        frames: [],
        raw: "ReferenceError: missingVar is not defined",
      },
    };
    const broken = setupAgentPanel({
      cells: [cellOf("c_1", "const x = 1;"), cellOf("c_2", "missingVar + 1;", { status: "error" })],
      executions: [failingExecution],
    });
    await flushPromises();
    const brokenInput = broken.wrapper.get<HTMLTextAreaElement>('[data-part="agent-prompt-input"]');
    await brokenInput.setValue("/fix");
    await nextTick();
    await brokenInput.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(broken.wrapper.findAll('[data-part="agent-mention-chip"]').map((c) => c.text())).toEqual(
      ["@cell-2"],
    );
    expect(brokenInput.element.value).toContain("@cell-2");
    expect(brokenInput.element.value).toContain("ReferenceError: missingVar is not defined");
  });
});

describe("AgentView collapsible tool-call steps", () => {
  it("renders running turn steps expanded and collapses finished turn steps behind a toggle", async () => {
    const runningTurn = makeTurn({
      id: "turn_running",
      status: "running",
      text: "",
      steps: [
        { id: "rs1", tool: "cell.read", summary: "Read cell 1", cell: "c_1", status: "ok" },
        { id: "rs2", tool: "cell.run", summary: "Running cell 2", cell: "c_2", status: "running" },
      ],
    });
    const finishedTurn = makeTurn({
      id: "turn_done",
      status: "ok",
    });

    const { wrapper, calls } = setupAgentPanel({
      turns: [finishedTurn, runningTurn],
      running: true,
    });
    await flushPromises();

    const articles = wrapper.findAll('[data-part="agent-turn"]');
    expect(articles).toHaveLength(2);

    const doneArticle = articles[0];
    const runningArticle = articles[1];
    expect(doneArticle).toBeDefined();
    expect(runningArticle).toBeDefined();
    if (doneArticle === undefined || runningArticle === undefined) return;

    // Running turn: no toggle button, steps expanded live.
    expect(runningArticle.find('[data-part="agent-steps-toggle"]').exists()).toBe(false);
    expect(runningArticle.findAll('[data-part="agent-step"]')).toHaveLength(2);

    // Finished turn: collapsed by default with toggle showing "3 steps".
    const toggle = doneArticle.get('[data-part="agent-steps-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.text()).toContain("3 steps");
    expect(doneArticle.findAll('[data-part="agent-step"]')).toHaveLength(0);

    // Clicking toggle expands all 3 steps and lets user jump to a step's cell.
    await toggle.trigger("click");
    await nextTick();
    expect(toggle.attributes("aria-expanded")).toBe("true");
    const steps = doneArticle.findAll('[data-part="agent-step"]');
    expect(steps).toHaveLength(3);

    await steps[0]?.get("button").trigger("click");
    expect(calls).toContainEqual(["ui.select", { cell: "c_1" }]);

    // Clicking toggle again collapses them.
    await toggle.trigger("click");
    await nextTick();
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(doneArticle.findAll('[data-part="agent-step"]')).toHaveLength(0);
  });
});
