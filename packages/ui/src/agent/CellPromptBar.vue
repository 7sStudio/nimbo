<!-- CellPromptBar: inline cell-scoped agent prompt bar (Mod+Shift+K or Fix with Agent) attached above a cell's code. -->
<script setup lang="ts">
import type { CellId } from "@jsnb/core";
import { ArrowUp, Sparkles, X } from "@lucide/vue";
import { nextTick, onMounted, ref } from "vue";

import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import { focusEditor } from "../store/typed";
import { useUiStore } from "../store/ui";

const props = defineProps<{
  cell: CellId;
  hasError?: boolean;
}>();

const agent = useAgentStore();
const ui = useUiStore();
const draft = ref(props.hasError ? "Fix the error in this cell and re-run it." : "");
const input = ref<HTMLInputElement | null>(null);

onMounted(() => {
  input.value?.focus();
  input.value?.select();
});

function restoreCellFocus(): void {
  const cellEl =
    input.value?.closest<HTMLElement>("[data-cell]") ??
    document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
  void nextTick(() => {
    if (ui.mode === "edit" && ui.selected === props.cell && focusEditor(props.cell)) return;
    const target = cellEl ?? document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
    target?.focus({ preventScroll: true });
  });
}

function close(): void {
  restoreCellFocus();
  agent.closeInline();
}

async function submit(): Promise<void> {
  const text = draft.value.trim();
  if (text === "" || agent.state.running || agent.sending) return;
  const ok = await agent.send(text, props.cell);
  if (ok) {
    draft.value = "";
    restoreCellFocus();
  }
}
</script>

<template>
  <div
    data-part="cell-prompt-bar"
    class="ui:flex ui:items-center ui:gap-2 ui:border-b ui:border-agent/30 ui:bg-agent/5 ui:px-3 ui:py-1.5 ui:has-focus-visible:border-agent/60"
    @dblclick.stop
    @keydown.stop
  >
    <Sparkles class="ui:shrink-0 ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
    <input
      ref="input"
      v-model="draft"
      type="text"
      aria-label="Edit this cell with agent"
      placeholder="Edit or fix this cell… (Enter to run, Esc to close)"
      class="ui:flex-1 ui:border-0 ui:bg-transparent ui:font-sans ui:text-ui ui:text-fg ui:placeholder:text-muted ui:focus-visible:outline-transparent"
      @keydown.enter.prevent="submit"
      @keydown.escape.prevent="close"
    />
    <button
      type="button"
      aria-label="Run cell prompt"
      :disabled="
        draft.trim() === '' ||
        agent.state.running ||
        agent.sending ||
        agent.availableProviders.length === 0
      "
      class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-agent ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fill-fg ui:focus-on-fill ui:disabled:opacity-40"
      @click="submit"
    >
      <ArrowUp class="ui:block-3 ui:inline-3" aria-hidden="true" />
      Run
    </button>
    <Tip label="Close cell prompt">
      <button
        type="button"
        aria-label="Close cell prompt"
        class="ui:inline-flex ui:cursor-pointer ui:items-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0.5 ui:text-muted ui:hover:text-fg"
        @click="close"
      >
        <X class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </button>
    </Tip>
  </div>
</template>
