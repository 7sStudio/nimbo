<!-- AgentSlashMenu: keyboard-navigable / slash-command popup above the Agent chat composer
     for mode switching (/plan, /ask), /context, effort levels, model switching, fixing, explaining, running, and resetting. -->
<script setup lang="ts">
import {
  BookOpen,
  ClipboardList,
  Cpu,
  Gauge,
  Layers,
  MessageCircleQuestion,
  Play,
  SquarePen,
  Wrench,
} from "@lucide/vue";
import { nextTick, ref, watch } from "vue";

export type SlashCommandIcon =
  "plan" | "ask" | "context" | "effort" | "model" | "fix" | "explain" | "run" | "new";

type SlashCommandOption = {
  readonly key: string;
  readonly command: string;
  readonly description: string;
  readonly icon: SlashCommandIcon;
  readonly badge?: string;
  readonly active?: boolean;
};

const props = defineProps<{
  open: boolean;
  items: readonly SlashCommandOption[];
  activeIndex: number;
  emptyText?: string;
}>();

const emit = defineEmits<{
  select: [key: string];
  hover: [index: number];
}>();

const list = ref<HTMLElement | null>(null);

watch(
  () => [props.open, props.activeIndex] as const,
  ([open, index]) => {
    if (!open) return;
    void nextTick(() => {
      const el = list.value?.querySelector<HTMLElement>(`[data-slash-index="${String(index)}"]`);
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
    id="agent-slash-listbox"
    ref="list"
    role="listbox"
    aria-label="Slash commands"
    data-part="agent-slash-menu"
    class="ui:absolute ui:inset-x-0 ui:inset-be-full ui:z-(--nimbo-z-overlay) ui:mbe-1 ui:flex ui:flex-col ui:gap-0.5 ui:overflow-y-auto ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:p-1 ui:shadow-pop ui:max-block-52"
  >
    <button
      v-for="(item, index) in props.items"
      :id="`agent-slash-option-${String(index)}`"
      :key="item.key"
      type="button"
      role="option"
      tabindex="-1"
      data-part="agent-slash-option"
      :data-command="item.command"
      :data-slash-index="index"
      :aria-selected="index === props.activeIndex"
      :class="[
        'ui:flex ui:w-full ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border-0 ui:px-2 ui:py-1 ui:text-start ui:text-tiny',
        index === props.activeIndex
          ? 'ui:bg-well ui:text-fg'
          : 'ui:bg-transparent ui:text-fg-2 ui:hover:bg-well/60 ui:hover:text-fg',
      ]"
      @mouseenter="emit('hover', index)"
      @mousedown.prevent="emit('select', item.key)"
    >
      <ClipboardList
        v-if="item.icon === 'plan'"
        class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <MessageCircleQuestion
        v-else-if="item.icon === 'ask'"
        class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Layers
        v-else-if="item.icon === 'context'"
        class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Gauge
        v-else-if="item.icon === 'effort'"
        class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Cpu
        v-else-if="item.icon === 'model'"
        class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Wrench
        v-else-if="item.icon === 'fix'"
        class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <BookOpen
        v-else-if="item.icon === 'explain'"
        class="ui:shrink-0 ui:text-server ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <Play
        v-else-if="item.icon === 'run'"
        class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <SquarePen
        v-else
        class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <span class="ui:shrink-0 ui:font-mono ui:text-fg">{{ item.command }}</span>
      <span class="ui:flex-1 ui:truncate ui:text-muted ui:min-inline-0">
        {{ item.description }}
      </span>
      <span
        v-if="item.badge !== undefined && item.badge !== ''"
        :class="[
          'ui:ms-auto ui:shrink-0 ui:rounded-control ui:px-1 ui:font-mono ui:text-tiny',
          item.active ? 'ui:bg-agent-soft ui:text-agent' : 'ui:text-faint',
        ]"
      >
        {{ item.badge }}
      </span>
    </button>
    <p v-if="props.items.length === 0" class="ui:m-0 ui:px-2 ui:py-1.5 ui:text-tiny ui:text-muted">
      {{ props.emptyText ?? "No matching commands." }}
    </p>
  </div>
</template>
