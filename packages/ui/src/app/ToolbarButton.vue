<!-- ToolbarButton: one item of the notebook toolbar, with its words or with its icon alone (the words then kept for screen readers); the same button draws the item in the bar and in the toolbar's measuring row, so both are as wide. -->
<script setup lang="ts">
import type { Tool } from "./toolbarFit";

const props = defineProps<{ tool: Tool; form: "label" | "icon" }>();
</script>

<template>
  <button
    type="button"
    :disabled="props.tool.disabled"
    :class="[
      'ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1.75 ui:font-inherit ui:text-tiny ui:whitespace-nowrap ui:block-6.5 ui:hover:bg-well ui:hover:text-fg ui:disabled:pointer-events-none ui:disabled:opacity-45',
      props.tool.muted ? 'ui:font-normal ui:text-muted' : 'ui:font-medium ui:text-fg-2',
    ]"
  >
    <component
      :is="each.is"
      v-for="(each, at) in props.tool.icons"
      :key="at"
      v-bind="each.props"
      :class="each.class"
      aria-hidden="true"
    />
    <span :class="props.form === 'icon' ? 'ui:visually-hidden' : ''">{{ props.tool.label }}</span>{{
      " "
    }}<span v-if="props.tool.short">{{ props.tool.short }}</span
    ><span
      v-if="props.tool.chip"
      class="ui:rounded-small ui:bg-well ui:px-1 ui:text-[0.6875rem] ui:leading-4"
      >{{ props.tool.chip }}</span
    >
  </button>
</template>
