<!-- TopBar: the notebook page's title bar (TitleBar): the menus, the command center naming the notebook, and the App Mode button on the right. -->
<script setup lang="ts">
import { LayoutDashboard } from "@lucide/vue";
import { computed } from "vue";

import Tip from "../primitives/tooltip/Tip.vue";
import TitleBar from "./TitleBar.vue";
import type { AppMenuSpec } from "./appMenus";
import type { TopBarModel } from "./models";

const props = defineProps<{ model: TopBarModel; menus: readonly AppMenuSpec[]; mac: boolean }>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();

const place = computed(() => props.model.file);
const placeTitle = computed(() =>
  props.model.folder === "" ? props.model.file : `${props.model.folder}/${props.model.file}`,
);
const run = (id: string, args?: Record<string, unknown>) => {
  emit("command", id, args);
};
</script>

<template>
  <TitleBar
    :menus="props.menus"
    :place="place"
    :place-title="placeTitle"
    :palette-open="props.model.paletteOpen"
    :mac="props.mac"
    :dirty="props.model.save !== 'saved'"
    @command="run"
  >
    <Tip label="Open in App Mode" detail="Show markdown and live outputs only" side="bottom">
      <button
        type="button"
        data-testid="topbar-app-mode"
        aria-label="Open in App Mode"
        class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1.75 ui:text-tiny ui:font-medium ui:text-fg-2 ui:block-6.5 ui:hover:bg-well ui:hover:text-fg"
        @click="run('ui.appMode.open')"
      >
        <LayoutDashboard class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        <span>App</span>
      </button>
    </Tip>
    <span data-testid="save-state" :data-save="props.model.save" class="ui:visually-hidden">{{
      props.model.save
    }}</span>
  </TitleBar>
</template>
