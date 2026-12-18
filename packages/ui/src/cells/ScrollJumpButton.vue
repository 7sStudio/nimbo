<!-- ScrollJumpButton: floating pill anchored at the bottom-right of the notebook scroll viewport when scrolling down or up through a very long code cell, jumping cleanly to its result, end, or top without shifting layout. -->
<script setup lang="ts">
import { ArrowDown, ArrowUp } from "@lucide/vue";

import type { ScrollJumpTarget } from "./useScrollJump";

const props = defineProps<{
  target: ScrollJumpTarget | null;
}>();

const emit = defineEmits<{
  jump: [];
}>();
</script>

<template>
  <div
    class="ui:pointer-events-none ui:sticky ui:inset-be-4 ui:z-(--nimbo-z-panel) ui:flex ui:items-end ui:justify-end ui:pe-4 ui:block-0"
  >
    <Transition
      enter-active-class="ui:motion-safe:transition"
      enter-from-class="ui:opacity-0 ui:motion-safe:translate-y-1.5"
      leave-active-class="ui:motion-safe:transition"
      leave-to-class="ui:opacity-0 ui:motion-safe:translate-y-1.5"
    >
      <button
        v-if="props.target !== null"
        type="button"
        data-testid="scroll-jump"
        :data-jump-kind="props.target.kind"
        :data-jump-direction="props.target.direction"
        class="ui:pointer-events-auto ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-border-2 ui:bg-bg/95 ui:px-2.5 ui:py-1.25 ui:text-tiny ui:font-medium ui:text-fg ui:shadow-pop ui:backdrop-blur-sm ui:hover:bg-surface-2 ui:motion-safe:transition"
        @click="emit('jump')"
      >
        <ArrowUp
          v-if="props.target.direction === 'up'"
          class="ui:shrink-0 ui:text-hot ui:block-3.5 ui:inline-3.5"
          aria-hidden="true"
        />
        <ArrowDown
          v-else
          class="ui:shrink-0 ui:text-hot ui:block-3.5 ui:inline-3.5"
          aria-hidden="true"
        />
        <span>{{ props.target.label }}</span>
      </button>
    </Transition>
  </div>
</template>
