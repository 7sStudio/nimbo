<!-- AgentMentionMenu: keyboard-navigable inline @-mention popup above the Agent chat composer
     listing notebook cells, live kernel variables, and workspace files. -->
<script setup lang="ts">
import type { AgentMention } from "@jsnb/core";
import { Braces, Code2, FileCode } from "@lucide/vue";
import { nextTick, ref, watch } from "vue";

type MentionCandidate = {
  readonly key: string;
  readonly kind: AgentMention["kind"];
  readonly label: string;
  readonly detail: string;
  readonly chipLabel: string;
  readonly mention: AgentMention;
  readonly searchText: string;
};

const props = defineProps<{
  open: boolean;
  items: readonly MentionCandidate[];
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
      el?.scrollIntoView({ block: "nearest" });
    });
  },
);

const kindLabel: Readonly<Record<MentionCandidate["kind"], string>> = {
  cell: "cell",
  variable: "var",
  file: "file",
  errors: "errors",
};
</script>

<template>
  <div
    v-if="props.open"
    id="agent-mention-listbox"
    ref="list"
    role="listbox"
    aria-label="Mention context"
    data-part="agent-mention-menu"
    class="ui:absolute ui:inset-x-0 ui:inset-be-full ui:z-(--nimbo-z-overlay) ui:mbe-1 ui:flex ui:flex-col ui:gap-0.5 ui:overflow-y-auto ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:p-1 ui:shadow-pop ui:max-block-48"
  >
    <button
      v-for="(item, index) in props.items"
      :id="`agent-mention-option-${String(index)}`"
      :key="item.key"
      type="button"
      role="option"
      tabindex="-1"
      data-part="agent-mention-option"
      :data-kind="item.kind"
      :data-mention-index="index"
      :aria-selected="index === props.activeIndex"
      :class="[
        'ui:flex ui:w-full ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border-0 ui:px-2 ui:py-1 ui:text-start ui:text-tiny',
        index === props.activeIndex
          ? 'ui:bg-well ui:text-fg'
          : 'ui:bg-transparent ui:text-fg-2 ui:hover:bg-well/60 ui:hover:text-fg',
      ]"
      @mouseenter="emit('hover', index)"
      @mousedown.prevent="emit('select', item)"
    >
      <Code2
        v-if="item.kind === 'cell'"
        class="ui:shrink-0 ui:text-server ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Braces
        v-else-if="item.kind === 'variable'"
        class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <FileCode
        v-else
        class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <span class="ui:shrink-0 ui:font-mono ui:text-fg">{{ item.label }}</span>
      <span v-if="item.detail !== ''" class="ui:flex-1 ui:truncate ui:text-muted ui:min-inline-0">
        {{ item.detail }}
      </span>
      <span class="ui:ms-auto ui:shrink-0 ui:font-mono ui:text-tiny ui:text-faint">
        {{ kindLabel[item.kind] }}
      </span>
    </button>
    <p v-if="props.items.length === 0" class="ui:m-0 ui:px-2 ui:py-1.5 ui:text-tiny ui:text-muted">
      {{ props.loadingVariables ? "Loading context…" : "No matching cells, variables, or files." }}
    </p>
  </div>
</template>
