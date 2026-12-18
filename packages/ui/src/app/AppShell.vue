<!-- AppShell: the frame both pages (Home and a notebook) are drawn in, so their chrome lines up wherever it shows: the top bar, the banners, one row of regions on the window's ground opening with the activity bar, and the status bar. Each page fills the row after the activity bar with its own regions. -->
<script setup lang="ts">
defineSlots<{
  top: () => unknown;
  banners: () => unknown;
  rail: () => unknown;
  default: () => unknown;
  footer: () => unknown;
}>();
</script>

<template>
  <div
    data-slot="shell"
    class="ui:grid ui:grid-cols-[minmax(0,1fr)] ui:grid-rows-[var(--nimbo-bar)_auto_minmax(0,1fr)_var(--nimbo-footer)] ui:overflow-clip ui:bg-ground ui:font-sans ui:text-ui ui:text-fg ui:tabular-nums ui:block-dvh ui:min-inline-0"
  >
    <div class="ui:min-inline-0"><slot name="top" /></div>
    <div class="ui:min-inline-0"><slot name="banners" /></div>
    <div data-slot="body" class="ui:flex ui:px-1.5 ui:min-block-0 ui:min-inline-0">
      <div
        data-slot="rail"
        class="ui:shrink-0 ui:overflow-clip ui:inline-(--nimbo-bar) ui:min-block-0"
      >
        <slot name="rail" />
      </div>
      <slot />
    </div>
    <div class="ui:min-inline-0"><slot name="footer" /></div>
  </div>
</template>
