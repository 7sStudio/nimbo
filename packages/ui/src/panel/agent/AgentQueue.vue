<!-- AgentQueue: the follow-ups waiting for the running turn to end, each to send at once or drop. -->
<script setup lang="ts">
import { CornerDownLeft, X } from "@lucide/vue";

import { useAgentStore } from "../../store/agent";

const agent = useAgentStore();
const emit = defineEmits<{ sending: [] }>();

function sendNow(id: string): void {
  emit("sending");
  void agent.sendNow(id);
}
</script>

<template>
  <div
    v-if="agent.queuedPrompts.length > 0"
    data-part="agent-queue"
    class="ui:flex ui:flex-col ui:gap-1"
  >
    <div
      v-for="item in agent.queuedPrompts"
      :key="item.id"
      data-part="agent-queued-item"
      class="ui:flex ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:px-1.5 ui:py-1 ui:text-tiny ui:min-inline-0"
    >
      <span class="ui:flex-1 ui:truncate ui:text-fg-2 ui:min-inline-0">{{ item.text }}</span>
      <span
        v-if="item.mode === 'plan' || item.mode === 'ask'"
        class="ui:shrink-0 ui:rounded-control ui:bg-client-soft ui:px-1 ui:font-mono ui:text-kbd ui:text-client-text"
      >
        {{ item.mode === "plan" ? "Plan" : "Ask" }}
      </span>
      <button
        type="button"
        data-part="agent-queued-send-now"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:gap-0.5 ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-1.5 ui:py-0.25 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-agent/60 ui:hover:text-fg"
        @click="sendNow(item.id)"
      >
        <CornerDownLeft class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
        Send now
      </button>
      <button
        type="button"
        data-part="agent-queued-remove"
        aria-label="Remove queued prompt"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0.5 ui:text-muted ui:hover:text-fg"
        @click="agent.removeQueuedPrompt(item.id)"
      >
        <X class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
