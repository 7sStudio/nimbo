<!-- NotebookTabs: compact IDE tab bar right beneath the TopBar on notebook pages. Shows every open notebook in the workspace, lets the user switch between them without stopping kernels, close tabs in place (or jump to an adjacent tab / Home when closing the active one), create a new notebook inline, or open the Quick Switcher. -->
<script setup lang="ts">
import { Plus, Search, X } from "@lucide/vue";
import { computed, nextTick, ref } from "vue";

import { keysShown } from "../keyboard/keymap";
import Kbd from "../primitives/kbd/Kbd.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import { useTabsStore } from "../store/tabs";

const props = defineProps<{ mac: boolean }>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();

const tabsStore = useTabsStore();
const creatingInline = ref(false);
const newName = ref("");
const newInput = ref<HTMLInputElement | null>(null);

const switcherKeys = computed(
  () => keysShown("ui.switcher.open", props.mac) ?? (props.mac ? "Cmd P" : "Ctrl P"),
);

async function openNewInput(): Promise<void> {
  creatingInline.value = true;
  newName.value = "";
  await nextTick();
  newInput.value?.focus();
}

function cancelNew(): void {
  creatingInline.value = false;
  newName.value = "";
}

function onNewBlur(): void {
  if (newName.value.trim() === "" && !tabsStore.creating) cancelNew();
}

async function submitNew(): Promise<void> {
  const created = await tabsStore.createNotebook(newName.value);
  if (created) cancelNew();
}
</script>

<template>
  <div
    data-testid="notebook-tabs"
    class="ui:flex ui:items-center ui:gap-1 ui:border-be ui:border-border ui:bg-ground ui:px-2 ui:block-8 ui:min-inline-0"
  >
    <div
      role="tablist"
      aria-label="Open notebooks"
      class="ui:flex ui:items-center ui:gap-1 ui:overflow-x-auto ui:block-full ui:min-inline-0"
    >
      <div
        v-for="tab in tabsStore.tabs"
        :key="tab.path"
        role="tab"
        data-part="notebook-tab"
        :data-notebook="tab.path"
        :data-active="tab.active ? 'true' : undefined"
        :aria-selected="tab.active"
        :class="[
          'ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1 ui:rounded-control ui:border ui:ps-2 ui:pe-1 ui:text-tiny ui:block-6.5 ui:max-inline-[14rem] ui:motion-safe:transition-colors',
          tab.active
            ? 'ui:border-border-2 ui:bg-surface ui:font-medium ui:text-fg'
            : 'ui:border-transparent ui:bg-transparent ui:text-fg-2 ui:hover:bg-well ui:hover:text-fg',
        ]"
      >
        <Tip :label="tab.path" side="bottom" :disabled="tab.folder === ''">
          <button
            type="button"
            :aria-current="tab.active ? 'page' : undefined"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:border-0 ui:bg-transparent ui:p-0 ui:font-inherit ui:text-current ui:min-inline-0"
            @click="tabsStore.switchTo(tab.path)"
            @auxclick.middle.prevent="void tabsStore.closeTab(tab.path)"
          >
            <span
              v-if="tab.dirty"
              data-part="tab-dirty"
              aria-label="Unsaved changes"
              class="ui:shrink-0 ui:leading-none ui:text-hot"
              >&#x25CF;</span
            >
            <span class="ui:ellipsis ui:min-inline-0">{{ tab.label }}</span>
          </button>
        </Tip>
        <Tip label="Close notebook" side="bottom">
          <button
            type="button"
            data-part="tab-close"
            :aria-label="`Close ${tab.label}`"
            :disabled="tabsStore.closing === tab.path"
            class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-small ui:border-0 ui:bg-transparent ui:text-muted ui:block-4.5 ui:inline-4.5 ui:hover:bg-well ui:hover:text-fg ui:disabled:pointer-events-none ui:disabled:opacity-45"
            @click.stop="void tabsStore.closeTab(tab.path)"
          >
            <X class="ui:block-3 ui:inline-3" aria-hidden="true" />
          </button>
        </Tip>
      </div>
    </div>

    <form
      v-if="creatingInline"
      class="ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1"
      @submit.prevent="void submitNew()"
    >
      <input
        ref="newInput"
        v-model="newName"
        type="text"
        data-part="tab-new-input"
        data-keys="capture"
        aria-label="New notebook name"
        placeholder="notebook.nimbo.ts"
        :disabled="tabsStore.creating"
        class="ui:rounded-control ui:border ui:border-focus ui:bg-surface ui:px-2 ui:font-mono ui:text-tiny ui:text-fg ui:block-6 ui:inline-36 ui:placeholder:text-muted"
        @keydown.escape.stop.prevent="cancelNew"
        @blur="onNewBlur"
      />
    </form>

    <Tip label="New notebook" side="bottom">
      <button
        type="button"
        data-part="tab-new"
        aria-label="New notebook"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:text-fg-2 ui:block-6.5 ui:inline-6.5 ui:hover:bg-well ui:hover:text-fg"
        @click="void openNewInput()"
      >
        <Plus class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </button>
    </Tip>

    <div class="ui:ms-auto ui:flex ui:shrink-0 ui:items-center">
      <Tip label="Quick Switcher" :keys="switcherKeys" side="bottom">
        <button
          type="button"
          data-part="tab-switcher"
          aria-label="Quick Switcher"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1.75 ui:font-inherit ui:text-tiny ui:text-fg-2 ui:block-6.5 ui:hover:bg-well ui:hover:text-fg"
          @click="emit('command', 'ui.switcher.open')"
        >
          <Search class="ui:block-3 ui:inline-3" aria-hidden="true" />
          <Kbd>{{ switcherKeys }}</Kbd>
        </button>
      </Tip>
    </div>
  </div>
</template>
