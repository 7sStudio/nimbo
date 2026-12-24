<!-- MarkdownCard: a markdown cell while it is edited: the same block as a code cell, its header row saying "editing" and how to render it back, then the markdown editor on white. Shift Enter, Cmd Enter, Esc or the header's Render renders it. A press on the header leaves the focus in the editor (Safari and Firefox do not focus a clicked button), so the editor stays open under the click; Tab still reaches the buttons. -->
<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";

import type { Leave } from "../editor/keymap";
import type { EditorSelectionSpan } from "../editor/setup";
import { useAgentStore } from "../store/agent";
import type { CardPage, CardState } from "./card";
import AgentMarks from "./AgentMarks.vue";
import CellEditor from "./CellEditor.vue";
import CellHead from "./CellHead.vue";
import type { CellModel } from "./models";

const CellPromptBar = defineAsyncComponent(() => import("../agent/CellPromptBar.vue"));

const props = defineProps<{ cell: CellModel; page: CardPage; state: CardState }>();
const emit = defineEmits<{
  command: [id: string, args?: Record<string, unknown>];
  change: [text: string];
  focus: [];
  blur: [];
  leave: [edge: Leave];
  caret: [line: number, column: number];
  selection: [selection: EditorSelectionSpan | null];
}>();

const agent = useAgentStore();
const showInlinePrompt = computed(() => agent.inlineCell === props.cell.id);
function editSelection(selection: EditorSelectionSpan): void {
  agent.openInline(props.cell.id, { cell: props.cell.id, ...selection });
}
function chatSelection(selection: EditorSelectionSpan): void {
  agent.pinSelection({ cell: props.cell.id, ...selection });
  agent.openPanel();
}
</script>

<template>
  <article
    data-part="markdown-card"
    data-selected=""
    data-current=""
    data-editing=""
    class="ui:group/cell ui:cell-block ui:flex ui:flex-col ui:min-inline-0 ui:motion-safe:animate-enter"
  >
    <CellHead
      :cell="props.cell"
      :about="''"
      :mac="props.page.mac"
      :off="props.page.off"
      :menu="props.state.menu"
      @mousedown.prevent
      @command="(id, args) => emit('command', id, args)"
    />
    <CellPromptBar v-if="showInlinePrompt" :cell="props.cell.id" />
    <AgentMarks
      v-slot="{ agentLines }"
      :cell="props.cell"
      :draft="props.state.draft !== undefined"
      :off="props.page.off"
      :mac="props.page.mac"
      @command="(id, args) => emit('command', id, args)"
    >
      <CellEditor
        :source="props.state.draft ?? props.cell.source"
        language="markdown"
        :word-wrap="true"
        :tab-size="props.page.tabSize"
        :label="`Cell ${props.cell.number} source`"
        :read-only="props.page.off"
        :editing="props.cell.editing"
        :caret="props.state.caret"
        :pending="props.state.draft !== undefined"
        :syntax="null"
        :words="props.page.words"
        :suggest="props.page.suggest"
        :agent-lines="agentLines"
        :cell="props.cell.id"
        :mac="props.page.mac"
        @change="(text) => emit('change', text)"
        @focus="emit('focus')"
        @blur="emit('blur')"
        @leave="(edge) => emit('leave', edge)"
        @caret="(line, column) => emit('caret', line, column)"
        @selection="(sel) => emit('selection', sel)"
        @edit-selection="editSelection"
        @chat-selection="chatSelection"
      />
    </AgentMarks>
  </article>
</template>
