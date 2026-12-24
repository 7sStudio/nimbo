<!-- NotebookDiffView: a notebook's diff, cell by cell (after ReviewNB and GitNotebooks): a summary line ("2 modified, 1 added, 1 removed"), the header's changes with Metadata Changes on, then the changed cells with the unchanged cells around them (notebookDiff.contextCells, one by default) and the rest folded into "N unchanged cells" rows that expand; Show Entire Notebook draws every cell. -->
<script setup lang="ts">
import type { DiffRow, NotebookDiff } from "@jsnb/core";
import { ChevronsUpDown } from "@lucide/vue";
import { computed, nextTick, ref } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import type { ChunkAction } from "./chunkActions";
import DiffCell from "./DiffCell.vue";
import { shownRows } from "./notebookRows";

const props = defineProps<{
  diff: NotebookDiff;
  sideBySide: boolean;
  /** Its metadata is a cell's title and manual switch, which a version is there to say: always shown. */
  titles?: boolean;
  /** Stage, Unstage or Discard of one cell's change, on each changed cell's head. */
  actions?: readonly ChunkAction[];
}>();
const emit = defineEmits<{
  action: [id: string, cell: string];
}>();
const settings = useSettingsStore();
const ui = useUiStore();
const dispatcher = useDispatcher();
const book = useNotebookStore();
const expanded = ref<ReadonlySet<string>>(new Set());
const options = computed(() => ({
  entire: settings.valueOf("notebookDiff.showEntireNotebook") === true,
  context: Number(settings.valueOf("notebookDiff.contextCells") ?? 1),
  metadata: props.titles || settings.valueOf("notebookDiff.showMetadata") === true,
  hideOutputs: settings.valueOf("notebookDiff.hideOutputs") === true,
  raw: settings.valueOf("notebookDiff.rawMarkdown") === true,
}));
const rows = computed(() =>
  shownRows(props.diff.rows, { ...options.value, expanded: expanded.value }),
);
const summary = computed(() => {
  const { added, removed, modified, moved } = props.diff.stats;
  const parts = [
    modified > 0 ? `${String(modified)} modified` : "",
    added > 0 ? `${String(added)} added` : "",
    removed > 0 ? `${String(removed)} removed` : "",
    moved > 0 ? `${String(moved)} moved` : "",
  ].filter(Boolean);
  const hidden =
    options.value.hideOutputs && props.diff.rows.some((row) => row.changes.outputs)
      ? " · outputs hidden"
      : "";
  return (parts.length === 0 ? "No cell changes" : parts.join(", ")) + hidden;
});
const expand = (key: string) => {
  expanded.value = new Set([...expanded.value, key]);
};
const shown = (value: unknown) => (value === undefined ? "—" : JSON.stringify(value));
/** The open notebook is the one compared, and has the cell. */
const isHere = (row: DiffRow): boolean =>
  ui.diff?.path === book.mirror.notebook?.path &&
  book.byId.has((row.after ?? row.before)?.id ?? "");
const open = async (cell: string): Promise<void> => {
  // not emitted: closed, this view is gone before the second one
  void dispatcher.dispatch("ui.page.close");
  await nextTick(); // the notebook is on the page again
  void dispatcher.dispatch("ui.select", { cell });
};
</script>

<template>
  <div data-testid="notebook-diff" class="ui:flex ui:flex-col ui:gap-2 ui:px-6 ui:py-4">
    <p class="ui:m-0 ui:text-small ui:text-muted" data-testid="diff-summary">{{ summary }}</p>
    <dl
      v-if="options.metadata && props.diff.header.length > 0"
      class="ui:m-0 ui:grid ui:grid-cols-[auto_1fr] ui:gap-x-3 ui:font-mono ui:text-tiny"
    >
      <template v-for="change in props.diff.header" :key="change.key">
        <dt class="ui:text-muted">{{ change.key }}</dt>
        <dd class="ui:m-0 ui:text-fg-2">{{ shown(change.from) }} → {{ shown(change.to) }}</dd>
      </template>
    </dl>
    <template v-for="item in rows" :key="item.key">
      <button
        v-if="item.kind === 'fold'"
        type="button"
        data-part="fold"
        class="ui:flex ui:cursor-pointer ui:items-center ui:gap-2 ui:border ui:border-dashed ui:border-border ui:bg-transparent ui:px-3 ui:font-inherit ui:text-small ui:text-muted ui:block-7 ui:hover:bg-well ui:hover:text-fg"
        @click="expand(item.key)"
      >
        <ChevronsUpDown class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        {{ item.count === 1 ? "1 unchanged cell" : `${String(item.count)} unchanged cells` }}
      </button>
      <DiffCell
        v-else
        :row="item.row"
        :changed="item.changed"
        :here="isHere(item.row)"
        :side-by-side="props.sideBySide"
        :raw-markdown="options.raw"
        :metadata="options.metadata"
        :outputs="!options.hideOutputs"
        :actions="props.actions"
        @open="open"
        @action="(id, cell) => emit('action', id, cell)"
      />
    </template>
  </div>
</template>
