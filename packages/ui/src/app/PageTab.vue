<!-- PageTab: the tab strip over a page shown in the main area of either page (Settings, Keyboard Shortcuts, a diff, the Tutorial), as VS Code's editor tab: its icon, its title and its close button, then whatever controls the page adds after it. It shares the first row's height with every region, so it lines up with the panels beside it. -->
<script setup lang="ts">
import { X } from "@lucide/vue";
import type { Component } from "vue";

import IconButton from "../primitives/icon-button/IconButton.vue";

const props = withDefaults(
  defineProps<{
    icon: Component;
    closeLabel: string;
    /** The close button's test id. */
    closeTestid?: string | undefined;
    /** The tab's tooltip: the full path of what it shows. */
    hint?: string | undefined;
    /** The page's own surface, which the tab takes so it opens onto the page. */
    surface?: "bg" | "sheet-2";
  }>(),
  { surface: "bg", hint: undefined, closeTestid: undefined },
);
defineEmits<{ close: [] }>();
defineSlots<{ default: () => unknown; after?: () => unknown }>();
const surfaces = { bg: "ui:bg-bg", "sheet-2": "ui:bg-sheet-2" } as const;
const iconClass = "ui:block-3.5 ui:inline-3.5";
</script>

<template>
  <div
    class="ui:flex ui:shrink-0 ui:items-stretch ui:border-be ui:border-border ui:bg-side ui:block-(--nimbo-band)"
  >
    <div
      :class="[
        'ui:flex ui:items-center ui:gap-2 ui:border-e ui:border-border ui:ps-3 ui:pe-1 ui:text-small ui:text-fg',
        surfaces[props.surface],
      ]"
      :title="props.hint"
    >
      <component
        :is="props.icon"
        :class="['ui:shrink-0 ui:text-muted', iconClass]"
        aria-hidden="true"
      />
      <slot />
      <IconButton
        :label="props.closeLabel"
        :data-testid="props.closeTestid"
        @click="$emit('close')"
      >
        <X :class="iconClass" aria-hidden="true" />
      </IconButton>
    </div>
    <slot name="after" />
  </div>
</template>
