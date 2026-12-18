<!-- SelectionPill: compact elevated pill showing a cell line-range selection across inline edit, composer, and turn cards. -->
<script setup lang="ts">
import type { AgentSelection } from "@jsnb/core";
import { Code2, X } from "@lucide/vue";
import { computed } from "vue";

import { cellFirstLine, formatSelectionRange } from "./cellMeta";

const props = withDefaults(
  defineProps<{
    selection: Pick<AgentSelection, "cell" | "startLine" | "endLine"> & { readonly text?: string };
    cellLabel?: string;
    removable?: boolean;
    clickable?: boolean;
    pinned?: boolean;
    size?: "sm" | "xs";
  }>(),
  {
    removable: false,
    clickable: false,
    pinned: false,
    size: "sm",
  },
);

const emit = defineEmits<{
  select: [];
  remove: [];
}>();

const range = computed(() => formatSelectionRange(props.selection));

const displayText = computed(() => {
  const cell = props.cellLabel?.trim() ?? "";
  return cell !== "" ? `${cell} · ${range.value}` : range.value;
});

const tooltip = computed(() => {
  if (props.selection.text === undefined) return undefined;
  const preview = cellFirstLine(props.selection.text);
  return preview !== "" ? preview : undefined;
});

const isSingleButton = computed(() => props.clickable && !props.removable);

const surfaceClasses = computed(() => [
  "ui:inline-flex ui:items-center ui:rounded-control ui:border ui:font-mono ui:text-tiny ui:text-fg ui:shadow-card ui:motion-safe:transition-colors ui:max-inline-full ui:min-inline-0",
  props.pinned ? "ui:border-agent/45 ui:bg-agent-soft" : "ui:border-border-2 ui:bg-sheet",
  props.clickable ? "ui:hover:border-agent/60" : "",
]);

const bodyPaddingClasses = computed(() =>
  props.size === "xs"
    ? "ui:gap-1 ui:px-1 ui:py-0.25 ui:leading-tight"
    : "ui:gap-1 ui:px-1.5 ui:py-0.5 ui:leading-snug",
);

const iconClasses = computed(() => [
  "ui:shrink-0",
  props.size === "xs" ? "ui:block-2.5 ui:inline-2.5" : "ui:block-3 ui:inline-3",
  props.pinned ? "ui:text-agent" : "ui:text-muted",
]);

const removeButtonClasses = computed(() => [
  "ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:text-muted ui:motion-safe:transition-colors ui:hover:text-fg",
  props.size === "xs" ? "ui:p-0.25 ui:me-0.5" : "ui:p-0.5 ui:me-0.5",
]);
</script>

<template>
  <button
    v-if="isSingleButton"
    type="button"
    data-part="selection-pill"
    :data-pinned="props.pinned ? 'true' : undefined"
    :data-size="props.size"
    :title="tooltip"
    :class="[surfaceClasses, bodyPaddingClasses, 'ui:cursor-pointer']"
    @click="emit('select')"
  >
    <Code2 :class="iconClasses" aria-hidden="true" />
    <span class="ui:truncate ui:min-inline-0">{{ displayText }}</span>
  </button>

  <span
    v-else
    data-part="selection-pill"
    :data-pinned="props.pinned ? 'true' : undefined"
    :data-size="props.size"
    :title="tooltip"
    :class="surfaceClasses"
  >
    <button
      v-if="props.clickable"
      type="button"
      data-part="selection-pill-trigger"
      :class="[
        bodyPaddingClasses,
        'ui:inline-flex ui:cursor-pointer ui:items-center ui:rounded-control ui:border-0 ui:bg-transparent ui:text-fg ui:min-inline-0',
      ]"
      @click="emit('select')"
    >
      <Code2 :class="iconClasses" aria-hidden="true" />
      <span class="ui:truncate ui:min-inline-0">{{ displayText }}</span>
    </button>

    <span v-else :class="[bodyPaddingClasses, 'ui:inline-flex ui:items-center ui:min-inline-0']">
      <Code2 :class="iconClasses" aria-hidden="true" />
      <span class="ui:truncate ui:min-inline-0">{{ displayText }}</span>
    </span>

    <button
      v-if="props.removable"
      type="button"
      data-part="selection-pill-remove"
      aria-label="Remove selection"
      :class="removeButtonClasses"
      @click.stop="emit('remove')"
    >
      <X class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
    </button>
  </span>
</template>
