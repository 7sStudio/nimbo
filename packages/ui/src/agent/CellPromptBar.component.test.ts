// Tests CellPromptBar (agent.sending disables Submit, focus restored to cell on Escape/Close,
// Markdown cell support) and EmptyNotebookHero (rounded-card + platform-aware shortcut).
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { h, nextTick } from "vue";

import { host } from "../app/fixtures/host.js";
import MarkdownBlock from "../cells/MarkdownBlock.vue";
import { cellOf, mountPanel, showNotebook } from "../fixtures/panels.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useAgentStore } from "../store/agent.js";
import CellPromptBar from "./CellPromptBar.vue";
import EmptyNotebookHero from "./EmptyNotebookHero.vue";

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
