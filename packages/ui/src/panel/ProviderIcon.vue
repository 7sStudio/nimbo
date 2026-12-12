<!-- ProviderIcon: monochrome 14x14 inline SVG brand marks for each AgentProviderId. -->
<script setup lang="ts">
import type { AgentProviderId } from "@jsnb/core";
import { Globe } from "@lucide/vue";

const props = defineProps<{
  readonly provider: AgentProviderId;
}>();
</script>

<template>
  <svg
    v-if="props.provider === 'claude'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path d="M8 1.75V14.25" />
    <path d="M1.75 8H14.25" />
    <path d="M3.6 3.6L12.4 12.4" />
    <path d="M12.4 3.6L3.6 12.4" />
  </svg>

  <svg
    v-else-if="props.provider === 'antigravity'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M3 13.25L8 2.5L13 13.25" />
    <path d="M5.4 9.75C6.8 8.75 9.2 8.75 10.6 9.75" />
    <circle cx="8" cy="12.5" r="0.9" fill="currentColor" stroke="none" />
  </svg>

  <svg
    v-else-if="props.provider === 'cursor'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.35"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M8 1.5L13.75 4.75V11.25L8 14.5L2.25 11.25V4.75L8 1.5Z" />
    <path d="M8 8L13.75 4.75V11.25L8 14.5V8Z" fill="currentColor" fill-opacity="0.28" />
    <path d="M2.25 4.75L8 8L13.75 4.75" />
    <path d="M8 8V14.5" />
  </svg>

  <svg
    v-else-if="props.provider === 'codex'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.3"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M6.2 5.2A3 3 0 0 1 11.6 6.2L10.4 8.3" />
    <path d="M10.4 5.2A3 3 0 0 1 12.2 10.3L9.8 10.3" />
    <path d="M11.6 8.8A3 3 0 0 1 7.2 12.8L6 10.7" />
    <path d="M9.8 10.8A3 3 0 0 1 4.4 9.8L5.6 7.7" />
    <path d="M5.6 10.8A3 3 0 0 1 3.8 5.7L6.2 5.7" />
    <path d="M4.4 7.2A3 3 0 0 1 8.8 3.2L10 5.3" />
  </svg>

  <svg
    v-else-if="props.provider === 'gemini'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
  >
    <path
      d="M8 1.25C8.85 5.15 10.85 7.15 14.75 8C10.85 8.85 8.85 10.85 8 14.75C7.15 10.85 5.15 8.85 1.25 8C5.15 7.15 7.15 5.15 8 1.25Z"
    />
  </svg>

  <svg
    v-else-if="props.provider === 'grok'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path d="M11.8 4.2A5.35 5.35 0 1 0 13.1 9.6" />
    <path d="M3 13L13.25 2.75" />
  </svg>

  <svg
    v-else-if="props.provider === 'opencode'"
    data-part="provider-icon"
    :data-provider="props.provider"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M4.75 6.25L7 8.25L4.75 10.25" />
    <path d="M8.5 10.25H11.25" />
  </svg>

  <Globe v-else data-part="provider-icon" :data-provider="props.provider" aria-hidden="true" />
</template>
