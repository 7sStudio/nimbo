<!-- AgentOutsideEdits: the edits left to review that agents outside this chat made (over the CLI or MCP); those of the
     chat's own turns are kept or undone on their turn. -->
<script setup lang="ts">
import type { CellId } from "@jsnb/core";
import { Check, FileDiff, ListFilter, Undo2 } from "@lucide/vue";
import { computed } from "vue";

import { plural } from "../../app/models";
import { linesOf, overOf, pendingEdit, whenOf, whoOf } from "../../cells/agentEdit";
import { useCellNames } from "../../cells/names";
import { useDispatcher } from "../../commands/dispatch";
import IconButton from "../../primitives/icon-button/IconButton.vue";
import { useNotebookStore } from "../../store/notebook";
import { useUiStore } from "../../store/ui";
import { rowAction, rowButton } from "../rows";

/** The cells the chat's turns already offer to keep or undo. */
const props = defineProps<{ inTurns: ReadonlySet<CellId> }>();

const dispatcher = useDispatcher();
const store = useNotebookStore();
const ui = useUiStore();
const names = useCellNames();

const rows = computed(() =>
  store.cellsInOrder.flatMap((cell, at) => {
    const edit = pendingEdit(cell.meta);
    if (edit === null || props.inTurns.has(cell.id)) return [];
    return [
      {
        id: cell.id,
        number: at + 1,
        name: names.value.get(cell.id) ?? "",
        lines: linesOf(edit.review.lines),
        who: whoOf(edit),
        how: [overOf(edit), whenOf(edit.at)].filter((part) => part !== "").join(", "),
      },
    ];
  }),
);
const writes = computed(() => dispatcher.available("cell.markReviewed", { cell: "c_000000" }));
const action = ["ui:block-6 ui:inline-6", rowAction, "ui:group-data-current/row:opacity-100"];
const actions = [
  { id: "cell.markReviewed", label: "Keep", icon: Check },
  { id: "ui.cell.revert", label: "Undo", icon: Undo2 },
  { id: "ui.cell.agentDiff", label: "Show Diff", icon: FileDiff },
];

function act(cell: string, id: string): void {
  ui.select(cell);
  void dispatcher.dispatch(id);
}
</script>

<template>
  <section
    v-if="rows.length > 0"
    class="ui:flex ui:flex-col ui:gap-1 ui:border-t ui:border-border ui:pt-2"
  >
    <div class="ui:flex ui:items-center ui:gap-2 ui:px-0.5 ui:block-7">
      <span class="ui:font-semibold">{{ plural(rows.length, "edit") }} to review</span>
      <IconButton
        label="Show Only These"
        side="top"
        :pressed="ui.filter === 'agentEdits'"
        class="ui:ms-auto ui:block-6 ui:inline-6 ui:aria-pressed:bg-sheet"
        @click="dispatcher.dispatch('ui.filter.agentEdits')"
      >
        <ListFilter class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
    </div>
    <ul aria-label="Agent edits to review" class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0">
      <li
        v-for="row in rows"
        :key="row.id"
        :data-current="ui.selected === row.id ? '' : undefined"
        class="ui:group/row ui:flex ui:flex-col"
      >
        <button
          type="button"
          :aria-current="ui.selected === row.id ? 'true' : undefined"
          :class="[rowButton, 'ui:items-start ui:py-1 ui:block-auto']"
          @click="dispatcher.dispatch('ui.select', { cell: row.id })"
        >
          <span
            class="ui:shrink-0 ui:text-end ui:font-mono ui:text-tiny ui:text-muted ui:inline-4"
            >{{ row.number }}</span
          >
          <span class="ui:flex ui:flex-col ui:min-inline-0">
            <span class="ui:ellipsis ui:font-mono ui:text-fg">{{ row.name }}</span>
            <span class="ui:text-tiny ui:font-normal ui:text-fg-2" data-part="lines">{{
              row.lines
            }}</span>
            <span class="ui:text-tiny ui:font-normal ui:text-muted" data-part="edit"
              ><span class="ui:text-agent">{{ row.who }}</span> {{ row.how }}</span
            >
          </span>
        </button>
        <span v-if="writes" class="ui:flex ui:gap-0.5 ui:ps-6 ui:pbe-1">
          <IconButton
            v-for="each in actions"
            :key="each.id"
            :label="each.label"
            :name="`${each.label}, cell ${String(row.number)}`"
            side="top"
            :class="action"
            @click="act(row.id, each.id)"
          >
            <component :is="each.icon" class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </IconButton>
        </span>
      </li>
    </ul>
  </section>
</template>
