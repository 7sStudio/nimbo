<!-- AgentMentionMenu: keyboard-navigable grouped @-mention popup above the Agent chat composer
     listing notebook cells (with TypeIcon, title, line count, error badge), @errors, live variables, and workspace files. -->
<script setup lang="ts">
import { AlertCircle, Braces, Code2, FileCode } from "@lucide/vue";
import { nextTick, ref, watch } from "vue";

import { typeTone } from "../cells/tones";
import TypeIcon from "../cells/TypeIcon.vue";
import type { MentionCandidate, MentionGroup } from "./useMentionPicker";

const props = defineProps<{
  open: boolean;
  groups: readonly MentionGroup[];
  activeIndex: number;
  loadingVariables?: boolean;
}>();

const emit = defineEmits<{
  select: [item: MentionCandidate];
  hover: [index: number];
}>();

const list = ref<HTMLElement | null>(null);

watch(
  () => [props.open, props.activeIndex] as const,
  ([open, index]) => {
    if (!open) return;
    void nextTick(() => {
      const el = list.value?.querySelector<HTMLElement>(`[data-mention-index="${String(index)}"]`);
      if (el !== null && el !== undefined && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    });
  },
);
</script>

<template>
  <div
    v-if="props.open"
    id="agent-mention-listbox"
    ref="list"
    role="listbox"
    aria-label="Mention context"
    data-part="agent-mention-menu"
    class="ui:absolute ui:inset-x-0 ui:inset-be-full ui:z-(--nimbo-z-overlay) ui:mbe-1 ui:flex ui:flex-col ui:gap-0.5 ui:overflow-y-auto ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:p-1 ui:shadow-pop ui:max-block-56"
  >
    <template v-for="group in props.groups" :key="group.key">
      <div
        role="presentation"
        data-part="agent-mention-group"
        :data-group="group.key"
        class="ui:px-2 ui:pt-1 ui:pb-0.5 ui:text-tiny ui:font-semibold ui:tracking-wide ui:text-faint ui:uppercase ui:first:pt-0.5"
      >
        {{ group.label }}
      </div>

      <button
        v-for="{ item, flatIndex } in group.items"
        :id="`agent-mention-option-${String(flatIndex)}`"
        :key="item.key"
        type="button"
        role="option"
        tabindex="-1"
        data-part="agent-mention-option"
        :data-kind="item.kind"
        :data-mention-index="flatIndex"
        :data-has-error="item.hasError ? 'true' : undefined"
        :aria-selected="flatIndex === props.activeIndex"
        :class="[
          'ui:flex ui:w-full ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border-0 ui:px-2 ui:py-1 ui:text-start ui:text-tiny',
          flatIndex === props.activeIndex
            ? 'ui:bg-well ui:text-fg'
            : item.kind === 'errors' && (item.errorCount ?? 0) > 0
              ? 'ui:bg-err-soft/60 ui:text-fg ui:hover:bg-err-soft'
              : 'ui:bg-transparent ui:text-fg-2 ui:hover:bg-well/60 ui:hover:text-fg',
        ]"
        @mouseenter="emit('hover', flatIndex)"
        @mousedown.prevent="emit('select', item)"
      >
        <TypeIcon
          v-if="item.kind === 'cell' && item.cellMeta !== undefined"
          :type="item.cellMeta.type"
          :class="['ui:shrink-0 ui:block-3 ui:inline-3', typeTone[item.cellMeta.type]]"
        />
        <AlertCircle
          v-else-if="item.kind === 'errors'"
          :class="[
            'ui:shrink-0 ui:block-3 ui:inline-3',
            (item.errorCount ?? 0) > 0 ? 'ui:text-err' : 'ui:text-muted',
          ]"
          aria-hidden="true"
        />
        <Braces
          v-else-if="item.kind === 'variable'"
          class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <FileCode
          v-else-if="item.kind === 'file'"
          class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <Code2 v-else class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3" aria-hidden="true" />

        <span class="ui:shrink-0 ui:font-mono ui:text-fg">{{ item.label }}</span>
        <span v-if="item.detail !== ''" class="ui:flex-1 ui:truncate ui:text-muted ui:min-inline-0">
          {{ item.detail }}
        </span>

        <span
          v-if="item.kind === 'cell' && item.cellMeta !== undefined"
          class="ui:ms-auto ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1"
        >
          <span
            v-if="item.cellMeta.hasError"
            data-part="agent-mention-error-badge"
            class="ui:rounded-control ui:bg-err-soft ui:px-1 ui:font-mono ui:text-kbd ui:text-err"
          >
            err
          </span>
          <span data-part="agent-mention-lines" class="ui:font-mono ui:text-tiny ui:text-faint">
            {{ item.cellMeta.lines }}L
          </span>
        </span>

        <span
          v-else-if="item.kind === 'errors' && (item.errorCount ?? 0) > 0"
          data-part="agent-mention-error-badge"
          class="ui:ms-auto ui:shrink-0 ui:rounded-control ui:bg-err-soft ui:px-1 ui:font-mono ui:text-kbd ui:text-err"
        >
          {{ item.errorCount }}
        </span>

        <span v-else class="ui:ms-auto ui:shrink-0 ui:font-mono ui:text-tiny ui:text-faint">
          {{ item.kind === "variable" ? "var" : item.kind }}
        </span>
      </button>
    </template>

    <p v-if="props.groups.length === 0" class="ui:m-0 ui:px-2 ui:py-1.5 ui:text-tiny ui:text-muted">
      {{ props.loadingVariables ? "Loading context…" : "No matching cells, variables, or files." }}
    </p>
  </div>
</template>
