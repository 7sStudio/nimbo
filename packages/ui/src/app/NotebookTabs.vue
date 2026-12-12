<!-- NotebookTabs: compact center-column tab bar right above the notebook toolbar. Shows every open notebook in the workspace, lets the user switch between them without stopping kernels, close tabs in place (or jump to an adjacent tab / Home when closing the active one), and open or create notebooks via the unified Quick Switcher. -->
<script setup lang="ts">
import { Plus, X } from "@lucide/vue";
import { computed } from "vue";

import { keysShown } from "../keyboard/keymap";
import Tip from "../primitives/tooltip/Tip.vue";
import { useTabsStore } from "../store/tabs";

const props = defineProps<{ mac: boolean }>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();

const tabsStore = useTabsStore();

const switcherKeys = computed(
  () => keysShown("ui.switcher.open", props.mac) ?? (props.mac ? "Cmd P" : "Ctrl P"),
);
</script>

<template>
  <div
    data-testid="notebook-tabs"
    class="ui:flex ui:shrink-0 ui:items-center ui:gap-1 ui:border-be ui:border-well ui:bg-ground ui:px-1.5 ui:block-8 ui:min-inline-0"
  >
    <nav
      aria-label="Open notebooks"
      class="ui:flex ui:items-center ui:gap-1 ui:overflow-x-auto ui:block-full ui:min-inline-0"
    >
      <div
        v-for="tab in tabsStore.tabs"
        :key="tab.path"
        data-part="notebook-tab"
        :data-notebook="tab.path"
        :data-active="tab.active ? 'true' : undefined"
        :class="[
          'ui:group/tab ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:ps-2.5 ui:pe-1 ui:text-tiny ui:block-6.5 ui:max-inline-[14rem] ui:motion-safe:transition-colors',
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
            :class="[
              'ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-5 ui:inline-5 ui:hover:bg-well ui:hover:text-fg ui:disabled:pointer-events-none ui:disabled:opacity-45 ui:motion-safe:transition-opacity',
              tab.active
                ? 'ui:opacity-100'
                : 'ui:opacity-60 ui:group-hover/tab:opacity-100 ui:focus-visible:opacity-100',
            ]"
            @click.stop="void tabsStore.closeTab(tab.path)"
          >
            <X class="ui:block-3.5 ui:inline-3.5" :stroke-width="2" aria-hidden="true" />
          </button>
        </Tip>
      </div>
    </nav>

    <Tip label="Open or create notebook" :keys="switcherKeys" side="bottom">
      <button
        type="button"
        data-part="tab-new"
        aria-label="Open or create notebook"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:text-fg-2 ui:block-6.5 ui:inline-6.5 ui:hover:bg-well ui:hover:text-fg"
        @click="emit('command', 'ui.switcher.open')"
      >
        <Plus class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </button>
    </Tip>
  </div>
</template>
