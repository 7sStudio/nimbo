<!-- NotebookTabs: compact center-column tab bar right above the notebook toolbar. Shows every open notebook in the workspace, lets the user switch between them without stopping kernels, rename notebooks inline by double-clicking a tab label, close tabs in place (or jump to an adjacent tab / Home when closing the active one), and open or create notebooks via the unified Quick Switcher. -->
<script setup lang="ts">
import { NotebookText, Plus, X } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import { keysShown } from "../keyboard/keymap";
import Tip from "../primitives/tooltip/Tip.vue";
import type { NotebookTab } from "../store/tabs";
import { useTabsStore } from "../store/tabs";

const props = defineProps<{ mac: boolean }>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();

const tabsStore = useTabsStore();

const switcherKeys = computed(
  () => keysShown("ui.switcher.open", props.mac) ?? (props.mac ? "Cmd P" : "Ctrl P"),
);

const editingPath = ref<string | null>(null);
const draft = ref("");
let inputEl: HTMLInputElement | null = null;
let committing = false;

function bindRenameInput(el: unknown): void {
  inputEl = el instanceof HTMLInputElement ? el : null;
}

watch(
  () => tabsStore.tabs,
  (next) => {
    if (
      editingPath.value !== null &&
      !committing &&
      !next.some((tab) => tab.path === editingPath.value)
    ) {
      editingPath.value = null;
      draft.value = "";
    }
  },
);

async function startRename(tab: NotebookTab): Promise<void> {
  if (tabsStore.renaming !== null || tabsStore.closing === tab.path) return;
  editingPath.value = tab.path;
  draft.value = tab.label;
  await nextTick();
  inputEl?.focus();
  inputEl?.select();
}

function cancelRename(): void {
  if (committing || tabsStore.renaming !== null) return;
  editingPath.value = null;
  draft.value = "";
}

async function commitRename(tab: NotebookTab, refocusOnError: boolean): Promise<void> {
  if (committing || editingPath.value !== tab.path || tabsStore.renaming === tab.path) return;
  committing = true;
  try {
    const ok = await tabsStore.renameTab(tab.path, draft.value);
    if (ok) {
      editingPath.value = null;
      draft.value = "";
    } else if (refocusOnError) {
      await nextTick();
      inputEl?.focus();
    }
  } finally {
    committing = false;
  }
}

async function blurRename(tab: NotebookTab): Promise<void> {
  if (committing || editingPath.value !== tab.path || tabsStore.renaming === tab.path) return;
  const trimmed = draft.value.trim();
  if (trimmed === "" || trimmed === tab.label) {
    cancelRename();
    return;
  }
  await commitRename(tab, false);
}
</script>

<template>
  <div
    data-testid="notebook-tabs"
    class="ui:flex ui:shrink-0 ui:items-stretch ui:bg-ground ui:block-(--nimbo-band) ui:min-inline-0"
  >
    <nav
      aria-label="Open notebooks"
      class="ui:flex ui:items-stretch ui:overflow-x-auto ui:block-full ui:min-inline-0"
    >
      <div
        v-for="tab in tabsStore.tabs"
        :key="tab.path"
        data-part="notebook-tab"
        :data-notebook="tab.path"
        :data-active="tab.active ? 'true' : undefined"
        :class="[
          'ui:group/tab ui:relative ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1.5 ui:border-e ui:border-bs-2 ui:border-be ui:border-e-well ui:ps-3.5 ui:pe-1.5 ui:text-small ui:block-full ui:max-inline-[15rem] ui:motion-safe:transition-colors',
          tab.active
            ? 'ui:border-bs-fg ui:border-be-side ui:bg-side ui:font-medium ui:text-fg'
            : 'ui:border-bs-transparent ui:border-be-well ui:bg-transparent ui:text-fg-2 ui:hover:bg-well ui:hover:text-fg',
        ]"
      >
        <div
          v-if="editingPath === tab.path"
          class="ui:inline-flex ui:items-center ui:gap-1.5 ui:min-inline-0"
        >
          <NotebookText
            :class="[
              'ui:shrink-0 ui:block-3.5 ui:inline-3.5',
              tab.active ? 'ui:text-fill' : 'ui:text-muted',
            ]"
            aria-hidden="true"
          />
          <span
            v-if="tab.dirty"
            data-part="tab-dirty"
            title="Unsaved changes"
            aria-label="Unsaved changes"
            class="ui:shrink-0 ui:text-[0.5rem] ui:leading-none ui:text-muted"
            >&#x25CF;</span
          >
          <input
            :ref="bindRenameInput"
            v-model="draft"
            type="text"
            data-part="tab-rename-input"
            data-keys="capture"
            :aria-label="`Rename ${tab.label}`"
            :disabled="tabsStore.renaming === tab.path"
            autocomplete="off"
            spellcheck="false"
            class="ui:rounded-small ui:border ui:border-accent ui:bg-sheet ui:px-1.5 ui:font-inherit ui:text-small ui:text-fg ui:block-6 ui:inline-[8.5rem] ui:min-inline-0 ui:disabled:opacity-45"
            @keydown.enter.prevent.stop="void commitRename(tab, true)"
            @keydown.esc.prevent.stop="cancelRename"
            @blur="void blurRename(tab)"
            @click.stop
            @dblclick.stop
          />
        </div>
        <Tip v-else :label="tab.path" side="bottom" :disabled="tab.folder === ''">
          <button
            type="button"
            :aria-current="tab.active ? 'page' : undefined"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:border-0 ui:bg-transparent ui:p-0 ui:font-inherit ui:text-current ui:block-full ui:min-inline-0"
            @click="tabsStore.switchTo(tab.path)"
            @dblclick.stop.prevent="void startRename(tab)"
            @auxclick.middle.prevent="void tabsStore.closeTab(tab.path)"
          >
            <NotebookText
              :class="[
                'ui:shrink-0 ui:block-3.5 ui:inline-3.5',
                tab.active ? 'ui:text-fill' : 'ui:text-muted',
              ]"
              aria-hidden="true"
            />
            <span
              v-if="tab.dirty"
              data-part="tab-dirty"
              title="Unsaved changes"
              aria-label="Unsaved changes"
              class="ui:shrink-0 ui:text-[0.5rem] ui:leading-none ui:text-muted"
              >&#x25CF;</span
            >
            <span
              data-part="tab-label"
              class="ui:ellipsis ui:min-inline-0"
              @dblclick.stop.prevent="void startRename(tab)"
              >{{ tab.label }}</span
            >
          </button>
        </Tip>
        <Tip label="Close notebook" side="bottom">
          <button
            type="button"
            data-part="tab-close"
            :aria-label="`Close ${tab.label}`"
            :disabled="tabsStore.closing === tab.path || tabsStore.renaming === tab.path"
            :class="[
              'ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-5 ui:inline-5 ui:hover:bg-well ui:hover:text-fg ui:disabled:pointer-events-none ui:disabled:opacity-45 ui:motion-safe:transition-opacity',
              tab.active
                ? 'ui:opacity-100'
                : 'ui:opacity-50 ui:group-hover/tab:opacity-100 ui:focus-visible:opacity-100',
            ]"
            @click.stop="void tabsStore.closeTab(tab.path)"
          >
            <X class="ui:block-3.5 ui:inline-3.5" :stroke-width="2" aria-hidden="true" />
          </button>
        </Tip>
      </div>
    </nav>

    <div class="ui:flex ui:shrink-0 ui:items-center ui:border-be ui:border-be-well ui:px-1.5">
      <Tip label="Open or create notebook" :keys="switcherKeys" side="bottom">
        <button
          type="button"
          data-part="tab-new"
          aria-label="Open or create notebook"
          class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:text-muted ui:block-6.5 ui:inline-6.5 ui:hover:bg-well ui:hover:text-fg"
          @click="emit('command', 'ui.switcher.open')"
        >
          <Plus class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
    </div>
    <div aria-hidden="true" class="ui:flex-1 ui:border-be ui:border-be-well" />
  </div>
</template>
