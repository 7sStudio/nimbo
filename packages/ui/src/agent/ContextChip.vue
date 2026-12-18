<!-- ContextChip: shared structured chip for composer mentions, sent-turn context badges, and changed-cell jump badges. -->
<script setup lang="ts">
import type { AgentMention, CellType } from "@jsnb/core";
import { AlertCircle, Braces, Code2, FileCode, X } from "@lucide/vue";
import { computed } from "vue";

import { typeTone } from "../cells/tones";
import TypeIcon from "../cells/TypeIcon.vue";

const props = withDefaults(
  defineProps<{
    kind: AgentMention["kind"];
    label: string;
    detail?: string;
    cellType?: CellType;
    hasError?: boolean;
    title?: string;
    clickable?: boolean;
    removable?: boolean;
    size?: "sm" | "xs";
  }>(),
  {
    hasError: false,
    clickable: false,
    removable: false,
    size: "sm",
  },
);

const emit = defineEmits<{
  select: [];
  remove: [];
}>();

const hasDetail = computed(() => props.detail !== undefined && props.detail !== "");
const isErrorTinted = computed(() => props.kind === "errors" || props.hasError);
const isSingleButton = computed(() => props.clickable && !props.removable);

const fallbackIcon = computed(() => {
  if (props.kind === "errors") return AlertCircle;
  if (props.kind === "variable") return Braces;
  if (props.kind === "file") return FileCode;
  return Code2;
});

const fallbackIconTone = computed(() => {
  if (props.kind === "errors") return "ui:text-err";
  if (props.kind === "variable") return "ui:text-agent";
  if (props.kind === "file") return "ui:text-client";
  return "ui:text-muted";
});

const surfaceClasses = computed(() => [
  "ui:inline-flex ui:items-center ui:rounded-control ui:border ui:text-tiny ui:text-fg ui:motion-safe:transition-colors ui:max-inline-full ui:min-inline-0",
  isErrorTinted.value ? "ui:border-err/40 ui:bg-err-soft" : "ui:border-border-2 ui:bg-sheet",
  props.clickable ? (isErrorTinted.value ? "ui:hover:border-err" : "ui:hover:border-agent/60") : "",
]);

const bodyPaddingClasses = computed(() =>
  props.size === "xs"
    ? "ui:gap-1 ui:px-1 ui:py-0.25 ui:leading-tight"
    : "ui:gap-1 ui:px-1.5 ui:py-0.5 ui:leading-snug",
);

const iconSizeClass = computed(() =>
  props.size === "xs" ? "ui:block-2.5 ui:inline-2.5" : "ui:block-3 ui:inline-3",
);

const removeButtonClasses = computed(() => [
  "ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:text-muted ui:motion-safe:transition-colors ui:hover:text-fg",
  props.size === "xs" ? "ui:p-0.25 ui:me-0.5" : "ui:p-0.5 ui:me-0.5",
]);

function onBodyClick(): void {
  if (props.clickable) emit("select");
}
</script>

<template>
  <button
    v-if="isSingleButton"
    type="button"
    data-part="context-chip"
    :data-kind="props.kind"
    :data-error="props.hasError ? 'true' : undefined"
    :data-size="props.size"
    :title="props.title"
    :class="[surfaceClasses, bodyPaddingClasses, 'ui:cursor-pointer']"
    @click="emit('select')"
  >
    <TypeIcon
      v-if="props.kind === 'cell' && props.cellType !== undefined"
      :type="props.cellType"
      :class="['ui:shrink-0', iconSizeClass, typeTone[props.cellType]]"
    />
    <component
      :is="fallbackIcon"
      v-else
      :class="['ui:shrink-0', iconSizeClass, fallbackIconTone]"
      aria-hidden="true"
    />
    <span class="ui:shrink-0 ui:font-mono ui:text-fg">{{ props.label }}</span>
    <span v-if="hasDetail" class="ui:truncate ui:text-muted ui:min-inline-0">{{
      props.detail
    }}</span>
    <span
      v-if="props.hasError"
      data-part="context-chip-error-dot"
      class="ui:shrink-0 ui:rounded-pill ui:bg-err ui:block-1.5 ui:inline-1.5"
      aria-hidden="true"
    />
  </button>

  <span
    v-else
    data-part="context-chip"
    :data-kind="props.kind"
    :data-error="props.hasError ? 'true' : undefined"
    :data-size="props.size"
    :title="props.title"
    :class="surfaceClasses"
  >
    <component
      :is="props.clickable ? 'button' : 'span'"
      :type="props.clickable ? 'button' : undefined"
      :data-part="props.clickable ? 'context-chip-trigger' : undefined"
      :class="[
        bodyPaddingClasses,
        'ui:inline-flex ui:items-center ui:min-inline-0',
        props.clickable
          ? 'ui:cursor-pointer ui:rounded-control ui:border-0 ui:bg-transparent ui:text-fg'
          : '',
      ]"
      @click="onBodyClick"
    >
      <TypeIcon
        v-if="props.kind === 'cell' && props.cellType !== undefined"
        :type="props.cellType"
        :class="['ui:shrink-0', iconSizeClass, typeTone[props.cellType]]"
      />
      <component
        :is="fallbackIcon"
        v-else
        :class="['ui:shrink-0', iconSizeClass, fallbackIconTone]"
        aria-hidden="true"
      />
      <span class="ui:shrink-0 ui:font-mono ui:text-fg">{{ props.label }}</span>
      <span v-if="hasDetail" class="ui:truncate ui:text-muted ui:min-inline-0">{{
        props.detail
      }}</span>
      <span
        v-if="props.hasError"
        data-part="context-chip-error-dot"
        class="ui:shrink-0 ui:rounded-pill ui:bg-err ui:block-1.5 ui:inline-1.5"
        aria-hidden="true"
      />
    </component>

    <button
      v-if="props.removable"
      type="button"
      data-part="context-chip-remove"
      :aria-label="`Remove ${props.label}`"
      :class="removeButtonClasses"
      @click.stop="emit('remove')"
    >
      <X class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
    </button>
  </span>
</template>
