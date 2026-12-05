<!-- Tooltip: the tooltip root (Reka TooltipRoot); shadcn-vue copy on our tokens. Esc closes an open one. -->
<script setup lang="ts">
import type { TooltipRootEmits, TooltipRootProps } from "reka-ui";
import { TooltipRoot, useForwardPropsEmits } from "reka-ui";
import { onBeforeUnmount, ref, watch } from "vue";

const props = defineProps<TooltipRootProps>();
const emits = defineEmits<TooltipRootEmits>();

const forwarded = useForwardPropsEmits(props, emits);

// Reka closes a tooltip on an Esc nobody handled, and the page's keys handle every Esc (they cancel or leave the
// editor) first: the tooltip listens for itself while it shows.
const shown = ref(false);
const close = (event: KeyboardEvent) => {
  if (event.key === "Escape") shown.value = false;
};
watch(shown, (now) => {
  if (now) window.addEventListener("keydown", close, { capture: true });
  else window.removeEventListener("keydown", close, { capture: true });
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", close, { capture: true });
});
</script>

<template>
  <TooltipRoot v-slot="slotProps" v-model:open="shown" data-slot="tooltip" v-bind="forwarded">
    <slot v-bind="slotProps" />
  </TooltipRoot>
</template>
