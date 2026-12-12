<!-- QuickSwitcher: ⌘P / Ctrl+P modal to jump between workspace notebooks, navigate to markdown headings or cells in the active notebook, or create a new `.nimbo.ts` notebook in one keystroke. -->
<script setup lang="ts">
import type { CellType, NotebookEntry } from "@jsnb/core";
import { FileCode2, Hash, Plus, Search } from "@lucide/vue";
import { computed, nextTick, onMounted, ref, watch } from "vue";

import TypeIcon from "../cells/TypeIcon.vue";
import { typeName } from "../cells/types";
import { useDispatcher } from "../commands/dispatch";
import { focusField } from "../primitives/command/typeAhead";
import Dialog from "../primitives/dialog/Dialog.vue";
import DialogContent from "../primitives/dialog/DialogContent.vue";
import DialogDescription from "../primitives/dialog/DialogDescription.vue";
import DialogTitle from "../primitives/dialog/DialogTitle.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import { useNotebookStore } from "../store/notebook";
import type { Overlay } from "../store/overlay";
import { headingsOf } from "../store/sections";
import {
  fuzzyScore,
  matchesExistingNotebook,
  normalizeNewNotebookName,
  tabFolder,
  tabLabel,
  useTabsStore,
} from "../store/tabs";
import { focusEditor } from "../store/typed";
import { useUiStore } from "../store/ui";
import { useWorkspaceStore } from "../store/workspace";

const props = defineProps<{ overlay: Overlay }>();

const dispatcher = useDispatcher();
const notebook = useNotebookStore();
const workspace = useWorkspaceStore();
const tabsStore = useTabsStore();
const ui = useUiStore();

const query = ref("");
const activeIndex = ref(0);
const listEl = ref<HTMLElement | null>(null);

let chosenCell: string | null = null;
const opener = document.activeElement;

const chip: Readonly<Record<CellType, string>> = {
  server: "ui:bg-server-soft ui:text-server",
  client: "ui:bg-client-soft ui:text-client",
  markdown: "ui:bg-md-soft ui:text-md",
};

type NotebookOption = {
  readonly kind: "notebook";
  readonly key: string;
  readonly path: string;
  readonly label: string;
  readonly folder: string;
  readonly open: boolean;
  readonly current: boolean;
  readonly score: number;
};

type CellOption = {
  readonly kind: "cell";
  readonly key: string;
  readonly cellId: string;
  readonly number: number;
  readonly cellType: CellType;
  readonly typeLabel: string;
  readonly isHeading: boolean;
  readonly headingPrefix: string;
  readonly text: string;
  readonly score: number;
};

type CreateOption = {
  readonly kind: "create";
  readonly key: string;
  readonly path: string;
  readonly label: string;
};

type SwitcherOption = NotebookOption | CellOption | CreateOption;

const allNotebooks = computed<readonly NotebookEntry[]>(() => {
  const listed = workspace.info?.notebooks ?? [];
  const current = tabsStore.currentPath;
  if (current === "" || listed.some((entry) => entry.path === current)) return listed;
  return [{ path: current, open: true, modifiedAt: null, bytes: null }, ...listed];
});

const notebookOptions = computed<readonly NotebookOption[]>(() => {
  const needle = query.value;
  const current = tabsStore.currentPath;
  return allNotebooks.value
    .map((entry): NotebookOption => {
      const label = tabLabel(entry.path);
      const score = Math.max(fuzzyScore(needle, label), fuzzyScore(needle, entry.path));
      const isCurrent = entry.path === current;
      return {
        kind: "notebook",
        key: `nb:${entry.path}`,
        path: entry.path,
        label,
        folder: tabFolder(entry.path),
        open: entry.open || isCurrent,
        current: isCurrent,
        score,
      };
    })
    .filter((option) => option.score > 0)
    .sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.path.localeCompare(b.path);
    });
});

const cellOptions = computed<readonly CellOption[]>(() => {
  const needle = query.value;
  const rows: { readonly option: CellOption; readonly order: number }[] = [];
  let order = 0;

  notebook.cellsInOrder.forEach((cell, at) => {
    const number = at + 1;
    const typeLabel = typeName[cell.type];
    const headings = cell.type === "markdown" ? headingsOf(cell.source) : [];
    if (headings.length > 0) {
      headings.forEach((heading, headingAt) => {
        const text = heading.text || `Cell ${String(number)}`;
        const score = Math.max(
          fuzzyScore(needle, text),
          fuzzyScore(needle, `cell ${String(number)}`),
          fuzzyScore(needle, typeLabel),
        );
        if (score > 0) {
          rows.push({
            order,
            option: {
              kind: "cell",
              key: `heading:${cell.id}:${String(headingAt)}`,
              cellId: cell.id,
              number,
              cellType: cell.type,
              typeLabel,
              isHeading: true,
              headingPrefix: "#".repeat(heading.level),
              text,
              score,
            },
          });
          order += 1;
        }
      });
      return;
    }

    const title = cell.meta.title?.trim() ?? "";
    const firstLine =
      cell.source
        .split("\n")
        .find((line) => line.trim() !== "")
        ?.trim() ?? "";
    const text = title || firstLine || "(empty)";
    const score = Math.max(
      fuzzyScore(needle, text),
      fuzzyScore(needle, cell.source),
      fuzzyScore(needle, `cell ${String(number)}`),
      fuzzyScore(needle, typeLabel),
    );
    if (score > 0) {
      rows.push({
        order,
        option: {
          kind: "cell",
          key: `cell:${cell.id}`,
          cellId: cell.id,
          number,
          cellType: cell.type,
          typeLabel,
          isHeading: false,
          headingPrefix: "",
          text,
          score,
        },
      });
      order += 1;
    }
  });

  if (needle.trim() === "") return rows.map((row) => row.option);
  return rows
    .sort((a, b) => b.option.score - a.option.score || a.order - b.order)
    .map((row) => row.option);
});

const createOption = computed<CreateOption | null>(() => {
  const trimmed = query.value.trim();
  if (trimmed === "") return null;
  const normalized = normalizeNewNotebookName(trimmed);
  if (normalized === null) return null;
  if (matchesExistingNotebook(allNotebooks.value, trimmed)) return null;
  return {
    kind: "create",
    key: `create:${normalized}`,
    path: normalized,
    label: `Create "${normalized}"`,
  };
});

const createFirst = computed(
  () => createOption.value !== null && notebookOptions.value.length === 0,
);

const sectionOrder = computed(() =>
  createFirst.value
    ? (["create", "notebooks", "cells"] as const)
    : (["notebooks", "cells", "create"] as const),
);

const flatOptions = computed<readonly SwitcherOption[]>(() => {
  const create = createOption.value === null ? [] : [createOption.value];
  return createFirst.value
    ? [...create, ...cellOptions.value]
    : [...notebookOptions.value, ...cellOptions.value, ...create];
});

const indexByKey = computed(
  () => new Map(flatOptions.value.map((option, index) => [option.key, index])),
);

const activeOption = computed<SwitcherOption | undefined>(
  () => flatOptions.value[activeIndex.value],
);

watch(query, () => {
  activeIndex.value = 0;
});

watch(flatOptions, (next) => {
  if (next.length === 0) activeIndex.value = 0;
  else if (activeIndex.value >= next.length) activeIndex.value = next.length - 1;
});

onMounted(() => {
  if (workspace.info !== null && notebook.started) void workspace.refreshInfo();
});

function closeOverlay(): void {
  if (ui.overlay?.kind === props.overlay.kind) ui.overlay = null;
}

function onOpenChange(open: boolean): void {
  if (!open) closeOverlay();
}

function optionId(index: number): string {
  return `quick-switcher-option-${String(index)}`;
}

async function scrollActiveIntoView(): Promise<void> {
  await nextTick();
  const active = listEl.value?.querySelector<HTMLElement>('[data-highlighted="true"]');
  active?.scrollIntoView({ block: "nearest" });
}

function move(delta: 1 | -1): void {
  const total = flatOptions.value.length;
  if (total === 0) return;
  activeIndex.value = (activeIndex.value + delta + total) % total;
  void scrollActiveIntoView();
}

function activate(option: SwitcherOption | undefined): void {
  if (option === undefined) return;
  if (option.kind === "notebook") {
    closeOverlay();
    void tabsStore.openNotebook(option.path);
    return;
  }
  if (option.kind === "cell") {
    chosenCell = option.cellId;
    closeOverlay();
    void dispatcher.dispatch("ui.select", { cell: option.cellId });
    return;
  }
  closeOverlay();
  void tabsStore.createNotebook(option.path);
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    activate(activeOption.value);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeOverlay();
  }
}

const rowOf = (cell: string | null) =>
  cell === null ? null : document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(cell)}"]`);

function returnFocus(event: Event): void {
  event.preventDefault();
  const row = rowOf(chosenCell);
  if (row !== null) {
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    return;
  }
  if (ui.mode === "edit" && ui.selected !== null && focusEditor(ui.selected)) return;
  const fromEditor = opener instanceof Element && opener.closest(".cm-editor") !== null;
  const target = fromEditor ? rowOf(ui.selected) : opener;
  if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
}
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogContent
      :show-close-button="false"
      data-testid="quick-switcher"
      data-overlay
      class="ui:inset-bs-[15vh] ui:translate-y-[0] ui:gap-0 ui:overflow-clip ui:border-border-2 ui:bg-surface ui:p-0 ui:max-inline-[min(35rem,calc(100%-2rem))]"
      @open-auto-focus="focusField"
      @close-auto-focus="returnFocus"
    >
      <DialogTitle class="ui:visually-hidden">Quick Switcher</DialogTitle>
      <DialogDescription class="ui:visually-hidden">
        Search workspace notebooks or cells, or type a name to create a new notebook.
      </DialogDescription>

      <div class="ui:flex ui:flex-col ui:bg-surface ui:min-inline-0">
        <div
          class="ui:flex ui:items-center ui:gap-2 ui:border-be ui:border-border ui:px-3 ui:block-10"
        >
          <Search class="ui:shrink-0 ui:text-muted ui:block-4 ui:inline-4" aria-hidden="true" />
          <input
            v-model="query"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-switcher-list"
            :aria-activedescendant="activeOption === undefined ? undefined : optionId(activeIndex)"
            aria-label="Search notebooks or cells, or type a name to create"
            placeholder="Search notebooks or cells, or type a name to create…"
            data-slot="command-input"
            data-part="switcher-input"
            class="ui:flex ui:border-0 ui:bg-transparent ui:py-2 ui:font-inherit ui:text-ui ui:text-fg ui:block-9 ui:inline-full ui:placeholder:text-muted ui:focus-visible:outline-transparent"
            @keydown="onInputKeydown"
          />
          <Kbd>Esc</Kbd>
        </div>

        <div
          id="quick-switcher-list"
          ref="listEl"
          role="listbox"
          aria-label="Notebooks and cells"
          class="ui:overflow-y-auto ui:p-1.5 ui:max-block-[min(24rem,55vh)]"
        >
          <p
            v-if="flatOptions.length === 0"
            class="ui:m-0 ui:py-6 ui:text-center ui:text-ui ui:text-muted"
          >
            No matching notebook or cell.
          </p>

          <template v-for="section in sectionOrder" :key="section">
            <div
              v-if="section === 'notebooks' && notebookOptions.length > 0"
              data-part="switcher-notebooks"
              class="ui:mbe-1.5"
            >
              <div
                class="ui:px-2 ui:py-1 ui:text-meta ui:font-medium ui:text-muted"
                aria-hidden="true"
              >
                Notebooks
              </div>
              <button
                v-for="item in notebookOptions"
                :id="optionId(indexByKey.get(item.key) ?? 0)"
                :key="item.key"
                type="button"
                role="option"
                data-part="switcher-option"
                :data-notebook="item.path"
                :data-highlighted="indexByKey.get(item.key) === activeIndex ? 'true' : undefined"
                :aria-selected="indexByKey.get(item.key) === activeIndex"
                :class="[
                  'ui:flex ui:cursor-default ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:px-2 ui:py-1.5 ui:text-start ui:font-inherit ui:text-ui ui:text-fg ui:inline-full',
                  indexByKey.get(item.key) === activeIndex
                    ? 'ui:bg-accent-soft'
                    : 'ui:bg-transparent',
                ]"
                @mouseenter="activeIndex = indexByKey.get(item.key) ?? 0"
                @click="activate(item)"
              >
                <FileCode2
                  class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
                  aria-hidden="true"
                />
                <span class="ui:ellipsis ui:font-medium ui:min-inline-0">{{ item.label }}</span>
                <span
                  v-if="item.folder !== ''"
                  class="ui:ellipsis ui:text-tiny ui:text-muted ui:min-inline-0"
                  >{{ item.folder }}</span
                >
                <span
                  v-if="item.open"
                  data-part="switcher-open-badge"
                  class="ui:ms-auto ui:shrink-0 ui:rounded-pill ui:bg-ok-soft ui:px-1.5 ui:py-0.5 ui:text-meta ui:font-medium ui:text-ok-text"
                >
                  Open
                </span>
              </button>
            </div>

            <div
              v-else-if="section === 'cells' && cellOptions.length > 0"
              data-part="switcher-cells"
              class="ui:mbe-1.5"
            >
              <div
                class="ui:px-2 ui:py-1 ui:text-meta ui:font-medium ui:text-muted"
                aria-hidden="true"
              >
                Cells &amp; Headings
              </div>
              <button
                v-for="item in cellOptions"
                :id="optionId(indexByKey.get(item.key) ?? 0)"
                :key="item.key"
                type="button"
                role="option"
                data-part="switcher-option"
                :data-cell-target="item.cellId"
                :data-highlighted="indexByKey.get(item.key) === activeIndex ? 'true' : undefined"
                :aria-selected="indexByKey.get(item.key) === activeIndex"
                :class="[
                  'ui:flex ui:cursor-default ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:px-2 ui:py-1.5 ui:text-start ui:font-inherit ui:text-ui ui:text-fg ui:inline-full',
                  indexByKey.get(item.key) === activeIndex
                    ? 'ui:bg-accent-soft'
                    : 'ui:bg-transparent',
                ]"
                @mouseenter="activeIndex = indexByKey.get(item.key) ?? 0"
                @click="activate(item)"
              >
                <span
                  v-if="item.isHeading"
                  class="ui:inline-flex ui:shrink-0 ui:items-center ui:justify-center ui:rounded-control ui:bg-md-soft ui:text-md ui:block-5 ui:inline-5"
                >
                  <Hash class="ui:block-3 ui:inline-3" aria-hidden="true" />
                </span>
                <span
                  v-else
                  :class="[
                    'ui:inline-flex ui:shrink-0 ui:items-center ui:justify-center ui:rounded-control ui:block-5 ui:inline-5',
                    chip[item.cellType],
                  ]"
                >
                  <TypeIcon :type="item.cellType" class="ui:block-3 ui:inline-3" />
                </span>

                <span
                  v-if="item.isHeading"
                  class="ui:shrink-0 ui:font-mono ui:text-tiny ui:text-muted"
                  >{{ item.headingPrefix }}</span
                >
                <span
                  :class="[
                    'ui:ellipsis ui:min-inline-0',
                    item.isHeading ? 'ui:font-medium' : 'ui:font-mono ui:text-code',
                  ]"
                  >{{ item.text }}</span
                >
                <span
                  class="ui:ms-auto ui:flex ui:shrink-0 ui:items-center ui:gap-1.5 ui:text-meta ui:text-muted"
                >
                  <span>{{ item.typeLabel }}</span>
                  <span class="ui:font-mono ui:tabular-nums">#{{ item.number }}</span>
                </span>
              </button>
            </div>

            <div
              v-else-if="section === 'create' && createOption !== null"
              :class="createFirst && cellOptions.length > 0 ? 'ui:mbe-1.5' : undefined"
            >
              <div
                class="ui:px-2 ui:py-1 ui:text-meta ui:font-medium ui:text-muted"
                aria-hidden="true"
              >
                Create
              </div>
              <button
                :id="optionId(indexByKey.get(createOption.key) ?? 0)"
                type="button"
                role="option"
                data-part="switcher-create"
                :data-notebook="createOption.path"
                :data-highlighted="
                  indexByKey.get(createOption.key) === activeIndex ? 'true' : undefined
                "
                :aria-selected="indexByKey.get(createOption.key) === activeIndex"
                :class="[
                  'ui:flex ui:cursor-default ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:px-2 ui:py-1.5 ui:text-start ui:font-inherit ui:text-ui ui:text-fg ui:inline-full',
                  indexByKey.get(createOption.key) === activeIndex
                    ? 'ui:bg-accent-soft'
                    : 'ui:bg-transparent',
                ]"
                @mouseenter="activeIndex = indexByKey.get(createOption.key) ?? 0"
                @click="activate(createOption)"
              >
                <Plus
                  class="ui:shrink-0 ui:text-ok ui:block-3.5 ui:inline-3.5"
                  aria-hidden="true"
                />
                <span class="ui:ellipsis ui:font-medium ui:min-inline-0">{{
                  createOption.label
                }}</span>
              </button>
            </div>
          </template>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
