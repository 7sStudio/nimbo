<!-- CellPromptBar: inline cell- or selection-scoped agent prompt bar (Mod+Shift+K or floating Edit pill) attached above a cell's code. -->
<script setup lang="ts">
import type { AgentSelection, CellId } from "@jsnb/core";
import { ArrowUp, Sparkles, X } from "@lucide/vue";
import { computed, nextTick, onMounted, ref } from "vue";

import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import type { EditorSelection } from "../store/fold";
import { useNotebookStore } from "../store/notebook";
import { focusEditor } from "../store/typed";
import { useUiStore } from "../store/ui";
import { cellHasError } from "./cellMeta";
import SelectionPill from "./SelectionPill.vue";

type QuickPreset = {
  readonly id: "fix" | "refactor" | "explain" | "types";
  readonly label: string;
  readonly prompt: string;
  readonly tone: "err" | "default";
};

const props = defineProps<{
  cell: CellId;
  hasError?: boolean;
}>();

const agent = useAgentStore();
const notebook = useNotebookStore();
const ui = useUiStore();
const draft = ref("");
const input = ref<HTMLInputElement | null>(null);
const wasEditing = ui.mode === "edit" && ui.selected === props.cell;

const activeSelection = computed<EditorSelection | null>(() =>
  agent.inlineSelection?.cell === props.cell ? agent.inlineSelection : null,
);

const hasCellError = computed(() => {
  if (props.hasError) return true;
  const cell = notebook.byId.get(props.cell);
  const diagCount = notebook.mirror.diagnostics.get(props.cell)?.length ?? 0;
  return cell !== undefined ? cellHasError(cell, diagCount) : diagCount > 0;
});

const presets = computed<readonly QuickPreset[]>(() => {
  const scoped = activeSelection.value !== null;
  const target = scoped ? "this selection" : "this cell";
  return [
    ...(hasCellError.value
      ? [
          {
            id: "fix" as const,
            label: "Fix",
            prompt: scoped
              ? "Fix the error in this selection and re-run the cell."
              : "Fix the error in this cell and re-run it.",
            tone: "err" as const,
          },
        ]
      : []),
    {
      id: "refactor",
      label: "Refactor",
      prompt: `Refactor ${target} for clarity and simplicity.`,
      tone: "default",
    },
    {
      id: "explain",
      label: "Explain",
      prompt: `Explain what ${target} does.`,
      tone: "default",
    },
    {
      id: "types",
      label: "Add types",
      prompt: `Add clear TypeScript types to ${target}.`,
      tone: "default",
    },
  ];
});

const placeholder = computed(() =>
  activeSelection.value !== null
    ? "Edit selection… (Enter to run, Esc to close)"
    : "Edit or fix this cell… (Enter to run, Esc to close)",
);

const busy = computed(() => agent.state.running || agent.sending);

onMounted(() => {
  input.value?.focus();
  input.value?.select();
});

function toAgentSelection(selection: EditorSelection): AgentSelection {
  return {
    cell: selection.cell,
    startLine: selection.startLine,
    endLine: selection.endLine,
    startCol: selection.startCol,
    endCol: selection.endCol,
    text: selection.text,
  };
}

function restoreCellFocus(): void {
  const cellEl =
    input.value?.closest<HTMLElement>("[data-cell]") ??
    document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
  const returnToEditor = (wasEditing || ui.mode === "edit") && ui.selected === props.cell;
  void nextTick(() => {
    if (returnToEditor && focusEditor(props.cell)) {
      if (ui.mode !== "edit") ui.setMode("edit");
      return;
    }
    const target = cellEl ?? document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
    target?.focus({ preventScroll: true });
  });
}

function widenToCell(): void {
  agent.openInline(props.cell, null);
  input.value?.focus();
}

function close(): void {
  restoreCellFocus();
  agent.closeInline();
}

async function submit(): Promise<void> {
  const text = draft.value.trim();
  if (text === "" || busy.value) return;
  const sel = activeSelection.value;
  const ok = await agent.send(
    text,
    sel === null ? { cell: props.cell } : { cell: props.cell, selection: toAgentSelection(sel) },
  );
  if (ok) {
    draft.value = "";
    restoreCellFocus();
  }
}

function applyPreset(preset: QuickPreset): void {
  if (busy.value) return;
  draft.value = preset.prompt;
  if (agent.availableProviders.length > 0) {
    void submit();
  } else {
    input.value?.focus();
  }
}
</script>

<template>
  <div
    data-part="cell-prompt-bar"
    class="ui:flex ui:flex-col ui:gap-1.5 ui:border-b ui:border-agent/30 ui:bg-agent/5 ui:px-3 ui:py-1.5 ui:has-focus-visible:border-agent/60"
    @dblclick.stop
    @keydown.stop
  >
    <div class="ui:flex ui:items-center ui:gap-2 ui:min-inline-0">
      <Sparkles class="ui:shrink-0 ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      <SelectionPill
        v-if="activeSelection !== null"
        :selection="activeSelection"
        removable
        size="sm"
        @remove="widenToCell"
      />
      <input
        ref="input"
        v-model="draft"
        type="text"
        :aria-label="
          activeSelection !== null ? 'Edit selected lines with agent' : 'Edit this cell with agent'
        "
        :placeholder="placeholder"
        class="ui:flex-1 ui:border-0 ui:bg-transparent ui:font-sans ui:text-ui ui:text-fg ui:min-inline-0 ui:placeholder:text-muted ui:focus-visible:outline-transparent"
        @keydown.enter.prevent="submit"
        @keydown.escape.prevent="close"
      />
      <button
        type="button"
        aria-label="Run cell prompt"
        :disabled="draft.trim() === '' || busy || agent.availableProviders.length === 0"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-agent ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fill-fg ui:focus-on-fill ui:disabled:opacity-40"
        @click="submit"
      >
        <ArrowUp class="ui:block-3 ui:inline-3" aria-hidden="true" />
        Run
      </button>
      <Tip label="Close cell prompt">
        <button
          type="button"
          aria-label="Close cell prompt"
          class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0.5 ui:text-muted ui:hover:text-fg"
          @click="close"
        >
          <X class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
    </div>

    <div
      v-if="draft.trim() === ''"
      data-part="cell-prompt-presets"
      class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:ps-5.5"
    >
      <button
        v-for="preset in presets"
        :key="preset.id"
        type="button"
        data-part="cell-prompt-preset"
        :data-preset="preset.id"
        :disabled="busy"
        :class="[
          'ui:inline-flex ui:cursor-pointer ui:items-center ui:rounded-control ui:border ui:px-1.5 ui:py-0.5 ui:font-sans ui:text-tiny ui:font-medium ui:disabled:cursor-not-allowed ui:disabled:opacity-40 ui:motion-safe:transition-colors',
          preset.tone === 'err'
            ? 'ui:border-err/35 ui:bg-err-soft ui:text-err-text ui:hover:border-err/60'
            : 'ui:border-border-2 ui:bg-sheet ui:text-fg-2 ui:hover:border-agent/50 ui:hover:text-fg',
        ]"
        @click="applyPreset(preset)"
      >
        {{ preset.label }}
      </button>
    </div>
  </div>
</template>
