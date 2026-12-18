import type { AgentProviderInfo, AgentTurn, CellId } from "@jsnb/core";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";

import type { CellDisplayMeta } from "../agent/cellMeta.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import AgentTurnCard from "./AgentTurnCard.vue";

const cellMeta = new Map<CellId, CellDisplayMeta>([
  [
    "c_1",
    {
      id: "c_1",
      index: 1,
      tag: "@cell-1",
      label: "Cell 1",
      title: "Load data",
      type: "server",
      lines: 12,
      hasError: false,
    },
  ],
  [
    "c_2",
    {
      id: "c_2",
      index: 2,
      tag: "@cell-2",
      label: "Cell 2",
      title: "Plot chart",
      type: "client",
      lines: 20,
      hasError: true,
    },
  ],
]);

function makeTurn(patch: Partial<AgentTurn> = {}): AgentTurn {
  return {
    id: "turn_1",
    prompt: "Update chart",
    provider: "claude",
    model: "sonnet",
    scope: "notebook",
    status: "ok",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:02.000Z",
    steps: [],
    text: "Done updating.",
    ...patch,
  };
}

type CardMountOptions = {
  readonly turn: AgentTurn;
  readonly renderMarkdown: ((source: string) => string) | null;
  readonly cellMetaById?: ReadonlyMap<CellId, CellDisplayMeta>;
  readonly diffSummaryById?: ReadonlyMap<CellId, string>;
  readonly otherProviders?: readonly AgentProviderInfo[];
  readonly running?: boolean;
  readonly readOnly?: boolean;
  readonly onJumpCell?: (cell: CellId) => void;
  readonly onOpenDiff?: (cell: CellId) => void;
  readonly onImplementPlan?: () => void;
};

function mountCard(initial: CardMountOptions) {
  const turn = ref<AgentTurn>(initial.turn);
  const running = ref<boolean>(initial.running ?? false);

  const Host = defineComponent({
    setup() {
      return () =>
        h(
          TooltipProvider,
          {},
          {
            default: () => [
              h(AgentTurnCard, {
                turn: turn.value,
                renderMarkdown: initial.renderMarkdown,
                cellMetaById: initial.cellMetaById ?? cellMeta,
                ...(initial.diffSummaryById === undefined
                  ? {}
                  : { diffSummaryById: initial.diffSummaryById }),
                otherProviders: initial.otherProviders ?? [],
                running: running.value,
                readOnly: initial.readOnly ?? false,
                ...(initial.onJumpCell === undefined ? {} : { onJumpCell: initial.onJumpCell }),
                ...(initial.onOpenDiff === undefined ? {} : { onOpenDiff: initial.onOpenDiff }),
                ...(initial.onImplementPlan === undefined
                  ? {}
                  : { onImplementPlan: initial.onImplementPlan }),
              }),
            ],
          },
        );
    },
  });

  const wrapper = mount(Host, { attachTo: document.body });
  return { wrapper, turn, running };
}

describe("AgentTurnCard", () => {
  it("memoizes markdown rendering across unrelated prop updates for the same (turn.id, turn.text)", async () => {
    const renderer = vi.fn((source: string) => `<p>${source}</p>`);
    const initialTurn = makeTurn({ id: "t_memo", text: "Memoized markdown body" });

    const { wrapper, turn, running } = mountCard({
      turn: initialTurn,
      renderMarkdown: renderer,
    });

    expect(renderer).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[data-part="agent-response"]').html()).toContain("Memoized markdown body");

    // Re-rendering with a new turn reference carrying identical (id, text) does NOT re-parse markdown.
    turn.value = { ...initialTurn };
    running.value = true;
    await nextTick();
    expect(renderer).toHaveBeenCalledTimes(1);

    // Updating turn.text re-parses exactly once.
    turn.value = { ...initialTurn, text: "Updated markdown body" };
    await nextTick();
    expect(renderer).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[data-part="agent-response"]').html()).toContain("Updated markdown body");

    wrapper.unmount();
  });

  it("renders clickable SelectionPill and ContextChip badges for attached turn context", async () => {
    const turn = makeTurn({
      selection: {
        cell: "c_2",
        startLine: 14,
        endLine: 28,
        text: "const chart = render();",
      },
      mentions: [
        { kind: "cell", cell: "c_1" },
        { kind: "errors" },
        { kind: "variable", name: "prices" },
        { kind: "file", path: "report.nimbo.ts" },
      ],
    });

    const onJump = vi.fn();
    const { wrapper } = mountCard({
      turn,
      renderMarkdown: (s: string) => `<p>${s}</p>`,
      onJumpCell: onJump,
    });

    const selPill = wrapper.get('[data-part="selection-pill"]');
    expect(selPill.text()).toContain("Cell 2 · L14–L28");
    await selPill.trigger("click");
    expect(onJump).toHaveBeenCalledWith("c_2");

    const chips = wrapper.findAll('[data-part="context-chip"]');
    expect(chips).toHaveLength(4);
    expect(chips[0]?.text()).toContain("@cell-1");
    await chips[0]?.trigger("click");
    expect(onJump).toHaveBeenCalledWith("c_1");
    expect(chips[1]?.text()).toContain("@errors");
    expect(chips[2]?.text()).toContain("@prices");
    expect(chips[3]?.text()).toContain("@report.nimbo.ts");

    wrapper.unmount();
  });

  it("renders Implement plan action on completed plan turns and emits implementPlan", async () => {
    const onImplement = vi.fn();
    const { wrapper } = mountCard({
      turn: makeTurn({ mode: "plan", status: "ok", text: "1. Edit cell 1\n2. Run all" }),
      renderMarkdown: (s: string) => `<p>${s}</p>`,
      onImplementPlan: onImplement,
    });

    expect(wrapper.get('[data-part="agent-turn-mode"]').text()).toBe("Plan");
    const btn = wrapper.get('[data-part="implement-plan"]');
    expect(btn.text()).toContain("Implement plan");

    await btn.trigger("click");
    expect(onImplement).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it("renders clickable changedCells jump pills with diff line counts and a Diff button", async () => {
    const onJump = vi.fn();
    const onDiff = vi.fn();
    const diffSummaries = new Map<CellId, string>([["c_2", "+4/-1"]]);

    const { wrapper } = mountCard({
      turn: makeTurn({ changedCells: ["c_1", "c_2"] }),
      renderMarkdown: (s: string) => `<p>${s}</p>`,
      diffSummaryById: diffSummaries,
      onJumpCell: onJump,
      onOpenDiff: onDiff,
    });

    const changed = wrapper.get('[data-part="agent-changed-cells"]');
    const pills = changed.findAll('[data-part="context-chip"]');
    expect(pills).toHaveLength(2);
    expect(pills[0]?.text()).toContain("Cell 1");
    expect(pills[1]?.text()).toContain("Cell 2");
    expect(pills[1]?.text()).toContain("+4/-1");

    await pills[1]?.trigger("click");
    expect(onJump).toHaveBeenCalledWith("c_2");

    await wrapper.get('[data-part="agent-diff-turn"]').trigger("click");
    expect(onDiff).toHaveBeenCalledWith("c_2");

    wrapper.unmount();
  });
});
