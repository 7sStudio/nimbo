<!-- CommandShortcut: the keyboard shortcut hint at the end of a command item; shadcn-vue copy on our tokens. -->
<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { cn } from "../cn";

const props = defineProps<{
  class?: HTMLAttributes["class"];
}>();
</script>

<template>
  <span
    data-slot="command-shortcut"
    :class="cn('ui:ms-auto ui:text-small ui:tracking-widest ui:text-muted', props.class)"
  >
    <slot />
  </span>
</template>
