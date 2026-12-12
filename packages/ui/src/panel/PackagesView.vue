<!-- PackagesView: the workspace's installed packages and npm search in their own side view. -->
<script setup lang="ts">
import PackagesSection from "./PackagesSection.vue";
import ViewHead from "./ViewHead.vue";
</script>

<template>
  <ViewHead id="side-title" title="Packages" region="side" />
  <div class="ui:flex ui:flex-1 ui:flex-col ui:overflow-y-auto ui:min-block-0">
    <PackagesSection />
  </div>
</template>
