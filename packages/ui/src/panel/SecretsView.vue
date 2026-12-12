<!-- SecretsView: the workspace's .env secrets and their flags in their own side view. -->
<script setup lang="ts">
import SecretsSection from "./SecretsSection.vue";
import ViewHead from "./ViewHead.vue";
</script>

<template>
  <ViewHead id="side-title" title="Secrets" region="side" />
  <div class="ui:flex ui:flex-1 ui:flex-col ui:overflow-y-auto ui:min-block-0">
    <SecretsSection />
  </div>
</template>
