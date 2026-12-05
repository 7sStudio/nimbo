<!-- TooltipProvider: the provider that shares tooltip delays with its subtree; shadcn-vue copy on our tokens; half a second's delay as VS Code's hovers have, none while moving between neighbours. -->
<script setup lang="ts">
import type { TooltipProviderProps } from "reka-ui";
import { TooltipProvider } from "reka-ui";

const props = withDefaults(defineProps<TooltipProviderProps>(), {
  delayDuration: 500,
  skipDelayDuration: 300,
});
</script>

<template>
  <TooltipProvider v-bind="props">
    <slot />
  </TooltipProvider>
</template>
