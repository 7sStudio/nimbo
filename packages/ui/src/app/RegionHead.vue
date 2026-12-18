<!-- RegionHead: the first row of a side panel, of the inspector or of the bottom panel, on either page: its title (the heading the region is named by), the region's own controls, and the icon that hides it with its key in the tooltip. The caller says what hiding does. -->
<script setup lang="ts">
import type { Component } from "vue";

import IconButton from "../primitives/icon-button/IconButton.vue";

defineProps<{
  /** The heading's id, which the region's aria-labelledby names. */
  id: string;
  title: string;
  /** The value of data-hide on the hide button: the region it hides. */
  region: string;
  /** The hide button's icon. */
  hideIcon: Component;
  /** The hide button's label; `Hide <title>` when not given. */
  hideLabel?: string;
  /** The key that hides it, in words. */
  hideKeys?: string | undefined;
  /** The title is for a screen reader alone: the region's own controls (the bottom panel's tabs) say what it is. */
  quiet?: boolean;
}>();
defineEmits<{ hide: [] }>();
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <header
    class="ui:flex ui:shrink-0 ui:items-center ui:gap-2 ui:block-(--nimbo-band) ui:min-inline-0"
  >
    <h2
      :id="id"
      :class="
        quiet
          ? 'ui:visually-hidden'
          : 'ui:m-0 ui:text-tiny ui:font-semibold ui:tracking-wide ui:whitespace-nowrap ui:text-fg-2 ui:uppercase'
      "
    >
      {{ title }}
    </h2>
    <span class="ui:flex ui:flex-1 ui:items-center ui:gap-2 ui:min-inline-0"><slot /></span>
    <IconButton
      :label="hideLabel ?? `Hide ${title}`"
      :keys="hideKeys"
      :data-hide="region"
      class="ui:block-6 ui:inline-6"
      @click="$emit('hide')"
    >
      <component :is="hideIcon" class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
    </IconButton>
  </header>
</template>
