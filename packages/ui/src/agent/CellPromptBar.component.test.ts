// Tests CellPromptBar (selection pill + widening to cell, selection payload sent to agent.send,
// quick-preset chips with error detection, agent.sending disables Submit, focus restored on Escape,
// Markdown cell support), shortcut plumbing (ui.agent.inline / ui.agent.focus), cellEvents blur rule,
// and EmptyNotebookHero.
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";

import { host } from "../app/fixtures/host.js";
import { cellEvents } from "../cells/cellEvents.js";
import { blurOutcome } from "../cells/editBlur.js";
import MarkdownBlock from "../cells/MarkdownBlock.vue";
import { uiCommands } from "../commands/ui.js";
import { cellOf, mountPanel, showNotebook } from "../fixtures/panels.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useAgentStore } from "../store/agent.js";
import type { EditorSelection } from "../store/fold.js";
import { addTypedEditor } from "../store/typed.js";
import { useUiStore } from "../store/ui.js";
import CellPromptBar from "./CellPromptBar.vue";
import EmptyNotebookHero from "./EmptyNotebookHero.vue";

const sampleSelection: EditorSelection = {
  cell: "c_sel1",
  from: 10,
  to: 48,
  startLine: 2,
  endLine: 4,
  startCol: 1,
  endCol: 15,
  text: "const total = items.reduce((a, b) => a + b, 0);",
};

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

describe("CellPromptBar", () => {
  it("disables Run while agent.sending is true and restores focus to the cell on Escape", async () => {
    const agent = useAgentStore();
    agent.providers = [{ id: "claude", name: "Claude Code", kind: "cli", available: true }];
    agent.openInline("c_md1");

    const wrapper = mount(
      {
        render: () =>
          h(TooltipProvider, {}, () =>
            h(
              "li",
              { "data-cell": "c_md1", tabindex: 0 },
              agent.inlineCell === "c_md1" ? [h(CellPromptBar, { cell: "c_md1" })] : [],
            ),
          ),
      },
      { attachTo: host() },
    );
    await flushPromises();

    const input = wrapper.get<HTMLInputElement>('[data-part="cell-prompt-bar"] input');
    await input.setValue("Rewrite this markdown section");
    const runBtn = wrapper.get('button[aria-label="Run cell prompt"]');
    expect(runBtn.attributes("disabled")).toBeUndefined();

    agent.sending = true;
    await nextTick();
    expect(runBtn.attributes("disabled")).toBeDefined();

    agent.sending = false;
    await nextTick();
    await input.trigger("keydown", { key: "Escape" });
    await flushPromises();

    expect(agent.inlineCell).toBeNull();
    expect(document.activeElement).toBe(wrapper.get('[data-cell="c_md1"]').element);
    wrapper.unmount();
  });

  it("renders SelectionPill for matching inlineSelection, sends AgentSelection, and widens to cell on remove", async () => {
    const agent = useAgentStore();
    agent.providers = [{ id: "claude", name: "Claude Code", kind: "cli", available: true }];
    const sendSpy = vi.spyOn(agent, "send").mockResolvedValue(true);
    agent.openInline("c_sel1", sampleSelection);

    const wrapper = mount(
      {
        render: () =>
          h(TooltipProvider, {}, () =>
            h("li", { "data-cell": "c_sel1", tabindex: 0 }, [h(CellPromptBar, { cell: "c_sel1" })]),
          ),
      },
      { attachTo: host() },
    );
    await flushPromises();

    const pill = wrapper.get('[data-part="selection-pill"]');
    expect(pill.text()).toContain("L2–L4");
    expect(pill.text()).not.toContain("Cell");

    // Submitting sends { cell, selection } converted to AgentSelection (no from/to offsets).
    const input = wrapper.get<HTMLInputElement>('[data-part="cell-prompt-bar"] input');
    await input.setValue("Extract helper");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith("Extract helper", {
      cell: "c_sel1",
      selection: {
        cell: "c_sel1",
        startLine: 2,
        endLine: 4,
        startCol: 1,
        endCol: 15,
        text: sampleSelection.text,
      },
    });

    // Re-open with selection, then click × to widen scope to whole cell.
    agent.openInline("c_sel1", sampleSelection);
    await nextTick();
    expect(wrapper.find('[data-part="selection-pill"]').exists()).toBe(true);

    await wrapper.get('[data-part="selection-pill-remove"]').trigger("click");
    await nextTick();
    expect(agent.inlineSelection).toBeNull();
    expect(wrapper.find('[data-part="selection-pill"]').exists()).toBe(false);
    expect(document.activeElement).toBe(input.element);

    // Submitting after widening sends only { cell } with no selection.
    await input.setValue("Clean up cell");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(sendSpy).toHaveBeenLastCalledWith("Clean up cell", { cell: "c_sel1" });
    wrapper.unmount();
  });

  it("stands above the selection in room the editor makes for it, and docks when widened", async () => {
    const agent = useAgentStore();
    const ui = useUiStore();
    agent.providers = [{ id: "claude", name: "Claude Code", kind: "cli", available: true }];
    const barHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(70);
    const rooms: (number | null)[] = [];
    const currentRect = {
      top: 520,
      bottom: 580,
      left: 340,
      right: 680,
      editorLeft: 320,
      editorRight: 960,
      viewTop: 100,
      viewBottom: 900,
    };
    const unregister = addTypedEditor("c_sel1", {
      write: () => undefined,
      run: () => false,
      focus: () => undefined,
      selectionRect: () => currentRect,
      promptSpace: (space) => rooms.push(space?.height ?? null),
    });
    try {
      agent.openInline("c_sel1", sampleSelection);

      const wrapper = mount(
        {
          render: () =>
            h(TooltipProvider, {}, () =>
              h("li", { "data-cell": "c_sel1", tabindex: 0 }, [
                h(CellPromptBar, { cell: "c_sel1" }),
              ]),
            ),
        },
        { attachTo: host() },
      );
      await flushPromises();

      const floatingBar = document.body.querySelector<HTMLElement>(
        '[data-part="cell-prompt-bar"][data-prompt-cell="c_sel1"]',
      );
      expect(floatingBar).not.toBeNull();
      expect(floatingBar?.dataset.floating).toBe("true");
      expect(Number.parseFloat(floatingBar?.style.top ?? "0")).toBe(currentRect.top - 70 - 8);
      expect(rooms).toEqual([86]);
      expect(Number.parseFloat(floatingBar?.style.left ?? "0")).toBeGreaterThanOrEqual(320);

      // the line scrolled out of the notebook: the bar stays at its edge, off the tabs above and the panel below
      const topAt = async (top: number): Promise<number> => {
        currentRect.top = top;
        window.dispatchEvent(new Event("scroll"));
        await new Promise((done) => requestAnimationFrame(done));
        await nextTick();
        return Number.parseFloat(floatingBar?.style.top ?? "0");
      };
      expect(await topAt(-300)).toBe(100 + 8);
      expect(await topAt(5000)).toBe(900 - 70 - 8);
      expect(await topAt(520)).toBe(520 - 70 - 8);

      // Focus inside the teleported floating bar stays with the owning cell (never exits edit mode).
      const floatingInput = floatingBar?.querySelector("input") ?? null;
      expect(
        blurOutcome("c_sel1", {
          ui: { overlay: ui.overlay, mode: "edit", palette: ui.palette },
          active: floatingInput,
          press: { at: 0, cell: null },
          now: 5000,
        }),
      ).toBe("stay");

      // Widening to the whole cell removes floating mode and docks back into the cell card.
      floatingBar?.querySelector<HTMLButtonElement>('[data-part="selection-pill-remove"]')?.click();
      await flushPromises();
      const dockedBar = wrapper.get('[data-part="cell-prompt-bar"]');
      expect(dockedBar.attributes("data-floating")).toBeUndefined();
      expect(rooms.at(-1)).toBeNull();
      wrapper.unmount();
    } finally {
      barHeight.mockRestore();
      unregister();
    }
  });

  it("shows quick-preset chips when draft is empty (including Fix on error) and submits on click", async () => {
    const errCell = cellOf("c_err1", "const broken = ;", { status: "error" });
    showNotebook([errCell]);
    const agent = useAgentStore();
    agent.providers = [{ id: "claude", name: "Claude Code", kind: "cli", available: true }];
    const sendSpy = vi.spyOn(agent, "send").mockResolvedValue(true);
    agent.openInline("c_err1");

    const { wrapper } = mountPanel({
      render: () => h(CellPromptBar, { cell: "c_err1" }),
    });
    await flushPromises();

    const labels = wrapper
      .findAll('[data-part="cell-prompt-preset"]')
      .map((btn) => btn.text().trim());
    expect(labels).toEqual(["Fix", "Refactor", "Explain", "Add types"]);

    // Typing hides presets; clearing brings them back.
    const input = wrapper.get<HTMLInputElement>('[data-part="cell-prompt-bar"] input');
    await input.setValue("Custom prompt");
    expect(wrapper.find('[data-part="cell-prompt-presets"]').exists()).toBe(false);
    await input.setValue("");
    expect(wrapper.find('[data-part="cell-prompt-presets"]').exists()).toBe(true);

    // Clicking Fix submits immediately when a provider is available.
    await wrapper.get('[data-preset="fix"]').trigger("click");
    await flushPromises();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]?.[0]).toMatch(/Fix/u);
    expect(sendSpy.mock.calls[0]?.[1]).toEqual({ cell: "c_err1" });
    wrapper.unmount();
  });

  it("omits Fix chip on healthy cells and fills draft when no provider is available", async () => {
    const okCell = cellOf("c_ok1", "const x = 1;", { status: "ok" });
    showNotebook([okCell]);
    const agent = useAgentStore();
    agent.providers = [];
    agent.openInline("c_ok1");

    const { wrapper } = mountPanel({
      render: () => h(CellPromptBar, { cell: "c_ok1" }),
    });
    await flushPromises();

    const labels = wrapper
      .findAll('[data-part="cell-prompt-preset"]')
      .map((btn) => btn.text().trim());
    expect(labels).toEqual(["Refactor", "Explain", "Add types"]);

    await wrapper.get('[data-preset="explain"]').trigger("click");
    const input = wrapper.get<HTMLInputElement>('[data-part="cell-prompt-bar"] input');
    expect(input.element.value).toContain("Explain");
    wrapper.unmount();
  });

  it("renders CellPromptBar inside MarkdownBlock when agent.inlineCell matches the markdown cell", async () => {
    const mdCell = cellOf("c_md0001", "# Heading", { type: "markdown" });
    showNotebook([mdCell]);
    const agent = useAgentStore();
    agent.openInline("c_md0001");

    const { wrapper } = mountPanel({
      render: () =>
        h(MarkdownBlock, {
          cell: {
            id: "c_md0001",
            number: 1,
            type: "markdown",
            source: "# Heading",
            status: "idle",
            stale: false,
            count: null,
            selected: true,
            current: true,
            editing: false,
            runOff: false,
            name: "Heading",
            about: "rendered",
            staleWhy: null,
            editedSince: false,
            routes: { count: 0, hits: 0 },
            run: { kind: "none" },
            autoRun: null,
            runBy: null,
            meta: {},
            folded: false,
            inside: "1 line",
            pinned: false,
            renaming: false,
          },
          source: "# Heading",
          page: {
            mac: false,
            host: {
              engines: undefined,
              fetchFullValue: () => Promise.resolve(new Blob()),
              tabUrl: () => "",
            },
            maxHeight: 200,
            sevenLines: true,
            wordWrap: true,
            tabSize: 2,
            words: () => [],
            suggest: () => ({ typing: false, triggerCharacters: false }),
            off: false,
            loadMore: () => Promise.reject(new Error("unused")),
            definedBy: () => "",
            functionSource: () => undefined,
          },
          menu: null,
        }),
    });
    await flushPromises();

    expect(wrapper.find('[data-part="cell-prompt-bar"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("selection shortcut plumbing and cellEvents blur rule", () => {
  it("plumbs ui.editorSelection through ui.agent.inline and pins it on ui.agent.focus", () => {
    const ui = useUiStore();
    const agent = useAgentStore();
    const commands = new Map(uiCommands().map((cmd) => [cmd.id, cmd]));

    ui.select("c_sel1");
    ui.setEditorSelection(sampleSelection);

    // Mod+Shift+K passes matching editorSelection to openInline.
    commands.get("ui.agent.inline")?.run();
    expect(agent.inlineCell).toBe("c_sel1");
    expect(agent.inlineSelection).toEqual(sampleSelection);

    // Switching selected cell does not carry another cell's selection into openInline.
    ui.select("c_other");
    commands.get("ui.agent.inline")?.run();
    expect(agent.inlineCell).toBe("c_other");
    expect(agent.inlineSelection).toBeNull();

    // Mod+L pins ui.editorSelection before opening the agent panel.
    commands.get("ui.agent.focus")?.run();
    expect(agent.pinnedSelection).toEqual(sampleSelection);
    expect(agent.panelOpen).toBe(true);
  });

  it("keeps ui.editorSelection across blur and only clears when the owning cell collapses", () => {
    const ui = useUiStore();
    const drafts = {
      change: vi.fn(),
      flush: vi.fn(() => Promise.resolve(true)),
    };
    const dispatcher = { dispatch: vi.fn(() => Promise.resolve(true)) };
    const onCell1 = cellEvents("c_sel1", { dispatcher, ui, drafts });
    const onCell2 = cellEvents("c_other", { dispatcher, ui, drafts });

    const span = {
      from: sampleSelection.from,
      to: sampleSelection.to,
      startLine: sampleSelection.startLine,
      endLine: sampleSelection.endLine,
      startCol: sampleSelection.startCol,
      endCol: sampleSelection.endCol,
      text: sampleSelection.text,
    };
    onCell1.selection(span);
    expect(ui.editorSelection).toEqual(sampleSelection);

    // Editor blur must NEVER wipe ui.editorSelection.
    onCell1.blur();
    expect(ui.editorSelection).toEqual(sampleSelection);

    // Another cell emitting null (e.g. remote update) must not clear c_sel1's selection.
    onCell2.selection(null);
    expect(ui.editorSelection).toEqual(sampleSelection);

    // Collapsing c_sel1 clears ui.editorSelection.
    onCell1.selection(null);
    expect(ui.editorSelection).toBeNull();
  });
});

describe("EmptyNotebookHero", () => {
  it("uses ui:rounded-card and platform-aware Cmd/Ctrl L wording without raw glyph", async () => {
    const { wrapper } = mountPanel(EmptyNotebookHero);
    await flushPromises();

    const hero = wrapper.get('[data-part="empty-notebook-hero"]');
    expect(hero.classes()).toContain("ui:rounded-card");
    expect(hero.classes()).not.toContain("ui:rounded-panel");
    expect(hero.text()).not.toContain("⌘L");
    expect(hero.text()).toMatch(/(?:Cmd|Ctrl) L/u);
    wrapper.unmount();
  });
});
