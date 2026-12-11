<!-- AppView: clean App Mode (?app) hiding code editors and workbench chrome to show markdown and live outputs only. -->
<script setup lang="ts">
import { stripNotebookExtension } from "@jsnb/core";
import { computed, inject, watchEffect } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { isMac } from "../keyboard/modes";
import CellResult from "../cells/CellResult.vue";
import MarkdownBlock from "../cells/MarkdownBlock.vue";
import { outputHostKey } from "../cells/outputHost";
import { useCells } from "../cells/useCells";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import { useContainersStore } from "../store/containers";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import Toasts from "./Toasts.vue";
import { usePageTheme } from "./usePageTheme";

const dispatcher = useDispatcher();
const store = useNotebookStore();
const ui = useUiStore();
const settings = useSettingsStore();
const containers = useContainersStore();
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

const rerunAll = () => {
  void dispatcher.dispatch("notebook.run", { select: "all" });
};

const exportApp = () => {
  void dispatcher.dispatch("ui.notebook.exportAppHtml");
};

const runCommand = (id: string, args?: Record<string, unknown>) => {
  void dispatcher.dispatch(id, args);
};

const showResult = (cell: (typeof cells.value)[number]): boolean => {
  const st = stateOf(cell, undefined);
  return (
    st.outputs.length > 0 ||
    st.error !== null ||
    cell.status === "running" ||
    containers.cells.has(cell.id)
  );
};
</script>

<template>
  <div class="jsnb-ui ui:bg-ground ui:font-sans ui:text-ui ui:text-fg ui:min-block-dvh">
    <TooltipProvider>
      <header
        class="ui:backdrop-blur-sm ui:sticky ui:inset-bs-0 ui:z-10 ui:flex ui:items-center ui:justify-between ui:border-b ui:border-border ui:bg-ground/90 ui:px-6 ui:py-2.5"
      >
        <span class="ui:text-title ui:font-medium ui:text-fg">{{ title }}</span>
        <div class="ui:flex ui:items-center ui:gap-2">
          <button
            type="button"
            data-testid="app-rerun"
            class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2.5 ui:py-1 ui:text-ui ui:text-fg ui:hover:bg-well"
            @click="rerunAll"
          >
            Re-run
          </button>
          <button
            type="button"
            data-testid="app-export"
            class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2.5 ui:py-1 ui:text-ui ui:text-fg ui:hover:bg-well"
            @click="exportApp"
          >
            Export HTML
          </button>
          <a
            :href="editUrl"
            data-testid="app-edit"
            class="ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2.5 ui:py-1 ui:text-ui ui:text-fg ui:no-underline ui:hover:bg-well"
          >
            Edit notebook
          </a>
        </div>
      </header>
      <main class="ui:mx-auto ui:flex ui:flex-col ui:gap-4 ui:px-6 ui:py-6 ui:max-inline-[60rem]">
        <template v-for="cell in cells" :key="cell.id">
          <MarkdownBlock
            v-if="cell.type === 'markdown'"
            :cell="cell"
            :source="cell.source"
            :page="page"
            :menu="stateOf(cell, undefined).menu"
            :section="false"
            :hidden="0"
          />
          <section v-else-if="showResult(cell)" :data-app-cell="cell.id" class="ui:min-inline-0">
            <CellResult :cell="cell" :page="page" :state="stateOf(cell, undefined)" />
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
  </div>
</template>
