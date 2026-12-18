<!-- ActivityRail: the column of icons at either edge of the window (Home's and a notebook's activity bar, the hidden inspector's icons). Its first button sits on the top line every region's first row shares; what goes in it is the caller's. -->
<script setup lang="ts">
defineProps<{ label: string }>();
defineSlots<{ default: () => unknown }>();
</script>

<template>
  <nav
    :aria-label="label"
    class="ui:flex ui:flex-col ui:items-center ui:gap-1 ui:pbe-2 ui:block-full"
  >
    <slot />
  </nav>
</template>
