<!-- AppView: clean App Mode (?app) hiding code editors and workbench chrome to show markdown and live outputs only. -->
<script setup lang="ts">
import type { CellId } from "@jsnb/core";
import { stripNotebookExtension } from "@jsnb/core";
import { Download, FastForward, LoaderCircle, Pencil } from "@lucide/vue";
import { computed, defineAsyncComponent, inject, watchEffect } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { isMac } from "../keyboard/modes";
import type { MetaPatch } from "../cells/card";
import CellResult from "../cells/CellResult.vue";
import MarkdownBlock from "../cells/MarkdownBlock.vue";
import type { CellModel } from "../cells/models";
import { outputHostKey } from "../cells/outputHost";
import { useCells } from "../cells/useCells";
import IconButton from "../primitives/icon-button/IconButton.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { copyText } from "../store/clipboard";
import { useContainersStore } from "../store/containers";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import Toasts from "./Toasts.vue";
import { useAnnouncer } from "./useAnnouncer";
import { usePageTheme } from "./usePageTheme";

const RunError = defineAsyncComponent(() => import("../cells/RunError.vue"));

const dispatcher = useDispatcher();
const store = useNotebookStore();
const ui = useUiStore();
const settings = useSettingsStore();
const containers = useContainersStore();
const announced = useAnnouncer();
usePageTheme(document.documentElement, globalThis.localStorage);

const host = inject(outputHostKey, {
  engines: undefined,
  fetchFullValue: (url: string, signal: AbortSignal) =>
    fetch(url, { signal }).then((r) => r.blob()),
  tabUrl: () => "",
});
const { cells, page, stateOf } = useCells(
  { store, ui, settings, containers },
  host,
  isMac(navigator.userAgent),
);

const appPage = computed(() => ({ ...page.value, app: true }));

const title = computed(() => {
  const path = store.mirror.notebook?.path ?? "";
  return path === "" ? "nimbo" : stripNotebookExtension(path.split("/").at(-1) ?? path);
});

watchEffect(() => {
  document.title = `${title.value} — nimbo`;
});

const editUrl = computed(() => {
  const params = new URLSearchParams(location.search);
  params.delete("app");
  const query = params.toString();
  return `${location.pathname}${query === "" ? "" : `?${query}`}`;
});

const running = computed(() => cells.value.some((cell) => cell.status === "running"));
const icon = "ui:block-4 ui:inline-4";

const rerunAll = () => {
  void dispatcher.dispatch("notebook.run", { select: "all" });
};

const exportApp = () => {
  void dispatcher.dispatch("ui.notebook.exportAppHtml");
};

const runCommand = (id: string, args?: Record<string, unknown>) => {
  void dispatcher.dispatch(id, args);
};

const runCellCommand = (cell: CellId, id: string, args?: Record<string, unknown>) => {
  ui.select(cell);
  void dispatcher.dispatch(id, args);
};

const updateCellMeta = (cell: CellId, patch: MetaPatch) => {
  runCommand("cell.update", { cell, meta: patch });
};

const copyOutput = (event: { readonly what: string }) => {
  ui.toast({ kind: "success", title: `Copied ${event.what === "json" ? "JSON" : event.what}` });
};

const copyTextToast = (text: string, what: string) => {
  void copyText(ui, text, what);
};

const shownEntries = computed(() =>
  cells.value
    .filter((cell) => !store.sections.hiddenBy.has(cell.id))
    .map((cell) => ({ cell, state: stateOf(cell, undefined) })),
);

const hiddenCount = (cell: CellId) =>
  store.byId.get(cell)?.meta.headingCollapsed === true
    ? (store.sections.heads.get(cell)?.size ?? 0)
    : 0;

const failedLineOf = (cell: CellModel): number | null => {
  if (cell.run.kind === "syntax") return cell.run.place.line;
  return cell.run.kind === "error" ? cell.run.line : null;
};

const failedColOf = (cell: CellModel): number | null =>
  cell.run.kind === "syntax" ? cell.run.place.col : null;

const showResult = (entry: (typeof shownEntries.value)[number]): boolean => {
  const { cell, state } = entry;
  if (cell.meta.outputsHidden === true) return false;
  return (
    state.outputs.length > 0 ||
    state.error !== null ||
    cell.status === "running" ||
    containers.cells.has(cell.id)
  );
};
</script>

<template>
  <div class="jsnb-ui ui:bg-result ui:font-sans ui:text-ui ui:text-fg ui:min-block-dvh">
    <TooltipProvider>
      <header
        class="ui:sticky ui:inset-bs-0 ui:z-(--nimbo-z-toolbar) ui:flex ui:items-center ui:justify-between ui:border-b ui:border-border ui:bg-result/90 ui:px-6 ui:py-1.75 ui:backdrop-blur-sm"
      >
        <span class="ui:text-title ui:font-medium ui:text-fg">{{ title }}</span>
        <div
          role="toolbar"
          aria-label="App"
          class="ui:shadow-xs ui:flex ui:items-center ui:gap-0.5 ui:rounded-card ui:border ui:border-border ui:bg-sheet ui:p-0.5"
        >
          <IconButton
            :label="running ? 'Running' : 'Run All'"
            :disabled="running || appPage.off"
            data-testid="app-rerun"
            @click="rerunAll"
          >
            <component
              :is="running ? LoaderCircle : FastForward"
              :class="[icon, 'ui:text-hot', running ? 'ui:motion-safe:animate-spin' : '']"
              aria-hidden="true"
            />
          </IconButton>
          <IconButton label="Export as HTML" data-testid="app-export" @click="exportApp">
            <Download :class="icon" aria-hidden="true" />
          </IconButton>
          <span class="ui:mx-0.5 ui:self-stretch ui:border-s ui:border-border" aria-hidden="true" />
          <Tip label="Edit Notebook" side="bottom">
            <a
              :href="editUrl"
              aria-label="Edit Notebook"
              data-testid="app-edit"
              class="ui:inline-flex ui:items-center ui:justify-center ui:rounded-control ui:text-muted ui:block-7 ui:inline-7 ui:hover:bg-well ui:hover:text-fg ui:motion-safe:transition-colors"
            >
              <Pencil :class="icon" aria-hidden="true" />
            </a>
          </Tip>
        </div>
      </header>
      <main
        class="ui:mx-auto ui:flex ui:flex-col ui:gap-6 ui:px-6 ui:py-8 ui:[--nimbo-cell-inset:0rem] ui:max-inline-[60rem]"
      >
        <template v-for="entry in shownEntries" :key="entry.cell.id">
          <MarkdownBlock
            v-if="entry.cell.type === 'markdown'"
            :cell="entry.cell"
            :source="entry.cell.source"
            :page="appPage"
            :menu="entry.state.menu"
            :section="store.sections.heads.has(entry.cell.id)"
            :hidden="hiddenCount(entry.cell.id)"
            @command="(id, args) => runCellCommand(entry.cell.id, id, args)"
          />
          <section
            v-else-if="showResult(entry)"
            :data-app-cell="entry.cell.id"
            class="ui:min-inline-0"
          >
            <CellResult
              :cell="entry.cell"
              :page="appPage"
              :state="entry.state"
              @command="(id, args) => runCellCommand(entry.cell.id, id, args)"
              @meta="(patch) => updateCellMeta(entry.cell.id, patch)"
              @copy="copyOutput"
              @copy-text="copyTextToast"
            />
            <RunError
              v-if="entry.state.error !== null"
              :cell="entry.cell.id"
              :error="entry.state.error"
              :source="entry.cell.source"
              :line="failedLineOf(entry.cell)"
              :col="failedColOf(entry.cell)"
              :in-client="entry.state.inClient"
              :off="appPage.off"
              :can-fix="false"
              @command="(id, args) => runCellCommand(entry.cell.id, id, args)"
              @copy-text="copyTextToast"
            />
          </section>
        </template>
      </main>
      <Toasts
        :toasts="ui.toasts"
        @command="runCommand"
        @dismiss="ui.dismiss"
        @pause="ui.pause"
        @resume="ui.resume"
      />
    </TooltipProvider>
    <p aria-live="polite" class="ui:visually-hidden" data-testid="announcer">{{ announced }}</p>
  </div>
</template>
