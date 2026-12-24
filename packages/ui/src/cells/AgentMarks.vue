<!-- AgentMarks: around a cell's code, the agent edit no one reviewed yet: the editor draws its changes, each to keep or undo (none while something typed is unsent, the text then differing from what the edit describes), and a row under the code settles them all at once or opens the whole diff. With a single change the code's own buttons say it all: the row then shows only while the keyboard's focus is in it, the editor's buttons being out of the tab order. -->
<script setup lang="ts">
import { reviewChanges } from "@jsnb/core";
import { Bot, Check, CheckCheck, FileDiff, Undo2 } from "@lucide/vue";
import { computed } from "vue";

import { plural } from "../app/models";
import type { AgentLines } from "../editor/setup";
import { keysShown } from "../keyboard/keymap";
import IconButton from "../primitives/icon-button/IconButton.vue";
import { markedLines, overOf, pendingEdit, whenOf, whoOf } from "./agentEdit";
import type { CellModel } from "./models";

const props = defineProps<{
  cell: CellModel;
  /** Something typed in the editor is not sent yet. */
  draft: boolean;
  /** The page cannot write here (a view-only tab, no connection). */
  off: boolean;
  mac: boolean;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
defineSlots<{ default: (scope: { agentLines: AgentLines | null }) => unknown }>();

const pending = computed(() => (props.draft ? null : pendingEdit(props.cell.meta)));
const changes = computed(() =>
  pending.value === null
    ? []
    : reviewChanges(pending.value.review.previousSource, props.cell.source),
);
const decide = (line: number, decision: "keep" | "undo") => {
  emit("command", decision === "keep" ? "ui.cell.keepChange" : "ui.cell.undoChange", { line });
};
const hint = (word: string, id: string): string => {
  const keys = keysShown(id, props.mac);
  return keys === undefined ? word : `${word} (${keys})`;
};
const agentLines = computed((): AgentLines | null =>
  pending.value === null
    ? null
    : {
        lines: markedLines(pending.value.review.lines),
        review: {
          changes: changes.value,
          decide: props.off ? null : decide,
          hints: {
            keep: hint("Keep Change", "ui.cell.keepChange"),
            undo: hint("Undo Change", "ui.cell.undoChange"),
          },
        },
      },
);
const about = computed(() => {
  const edit = pending.value;
  return edit === null
    ? ""
    : [whoOf(edit), overOf(edit), whenOf(edit.at)].filter((part) => part !== "").join(" ");
});
const single = computed(() => changes.value.length === 1);
</script>

<template>
  <div class="ui:flex ui:flex-col ui:bg-sheet">
    <slot :agent-lines="agentLines" />
    <div
      v-if="pending !== null"
      data-part="agent-review"
      role="group"
      :aria-label="`Agent edit of cell ${String(props.cell.number)}`"
      :class="[
        'ui:flex ui:items-center ui:gap-0.5 ui:ps-(--nimbo-cell-inset) ui:pe-4 ui:pbe-1.5 ui:text-tiny ui:text-muted',
        single ? 'ui:not-has-focus-visible:visually-hidden' : '',
      ]"
    >
      <span class="ui:me-1 ui:inline-flex ui:items-center ui:gap-1.5" :title="about">
        <Bot class="ui:shrink-0 ui:text-agent ui:block-3.25 ui:inline-3.25" aria-hidden="true" />
        {{ changes.length === 0 ? "Type changed" : plural(changes.length, "change") }}
      </span>
      <template v-if="!props.off">
        <IconButton
          :label="changes.length > 1 ? 'Keep All' : 'Keep'"
          side="top"
          data-part="agent-keep"
          class="ui:block-6 ui:inline-6"
          @click="emit('command', 'cell.markReviewed')"
        >
          <component
            :is="changes.length > 1 ? CheckCheck : Check"
            class="ui:block-3.5 ui:inline-3.5"
            aria-hidden="true"
          />
        </IconButton>
        <IconButton
          :label="changes.length > 1 ? 'Undo All' : 'Undo'"
          side="top"
          data-part="agent-undo"
          class="ui:block-6 ui:inline-6"
          @click="emit('command', 'ui.cell.revert')"
        >
          <Undo2 class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </IconButton>
      </template>
      <IconButton
        label="Show Diff"
        side="top"
        class="ui:block-6 ui:inline-6"
        @click="emit('command', 'ui.cell.agentDiff')"
      >
        <FileDiff class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
    </div>
  </div>
</template>
