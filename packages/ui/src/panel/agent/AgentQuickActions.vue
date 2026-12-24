<!-- AgentQuickActions: what an empty chat offers to do with one click: fix the last failing cell, explain or refactor
     the selection, else summarize or run the notebook. -->
<script setup lang="ts">
import type { AgentMention, AgentMode, CellId } from "@jsnb/core";
import { computed } from "vue";

import type { CellDisplayMeta } from "../../agent/cellMeta";
import { useAgentStore } from "../../store/agent";
import { toAgentSelection, useActiveSelection } from "./useActiveSelection";

type QuickAction = {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly mode?: AgentMode;
  readonly mentions?: readonly AgentMention[];
  readonly useSelection?: boolean;
};

const props = defineProps<{
  cellMetaById: ReadonlyMap<CellId, CellDisplayMeta>;
  disabled: boolean;
}>();
const emit = defineEmits<{ sending: [] }>();

const agent = useAgentStore();
const { active: activeSelection } = useActiveSelection();

const actions = computed<readonly QuickAction[]>(() => {
  const found: QuickAction[] = [];
  const failing = [...props.cellMetaById.values()].findLast((meta) => meta.hasError);
  if (failing !== undefined) {
    found.push({
      id: "fix-error",
      label: `Fix ${failing.label} error`,
      prompt: `Fix the error in ${failing.tag} and verify that the cell runs cleanly.`,
      mentions: [{ kind: "cell", cell: failing.id }, { kind: "errors" }],
    });
  }
  if (activeSelection.value !== null) {
    found.push(
      {
        id: "explain-selection",
        label: "Explain selection",
        prompt: "Explain the selected code and how it fits into this notebook.",
        mode: "ask",
        useSelection: true,
      },
      {
        id: "refactor-selection",
        label: "Refactor selection",
        prompt: "Refactor the selected code for clarity and correctness.",
        useSelection: true,
      },
    );
  }
  if (found.length > 0) return found;
  return [
    {
      id: "summarize-notebook",
      label: "Summarize notebook",
      prompt: "Summarize what this notebook computes and how its cells depend on each other.",
      mode: "ask",
    },
    {
      id: "run-verify",
      label: "Run & verify all",
      prompt: "Run all cells in this notebook and verify that everything succeeds without errors.",
    },
  ];
});

function run(quick: QuickAction): void {
  if (props.disabled) return;
  const mode = quick.mode ?? agent.selectedMode;
  if (quick.mode !== undefined) agent.setMode(quick.mode);
  const selection = quick.useSelection
    ? toAgentSelection(activeSelection.value?.selection)
    : undefined;
  if (quick.useSelection && agent.pinnedSelection !== null) agent.clearPinnedSelection();
  emit("sending");
  void agent.send(quick.prompt, {
    mode,
    ...(selection === undefined ? {} : { selection }),
    ...(quick.mentions === undefined ? {} : { mentions: quick.mentions }),
  });
}
</script>

<template>
  <div data-part="agent-quick-actions" class="ui:flex ui:flex-wrap ui:gap-1.5 ui:pt-1">
    <button
      v-for="quick in actions"
      :key="quick.id"
      type="button"
      data-part="agent-quick-action"
      :data-action="quick.id"
      :disabled="disabled"
      class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:px-2 ui:py-1 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-agent/60 ui:hover:text-fg ui:disabled:cursor-default ui:disabled:opacity-50 ui:motion-safe:transition-colors"
      @click="run(quick)"
    >
      {{ quick.label }}
    </button>
  </div>
</template>
