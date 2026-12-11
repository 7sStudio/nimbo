<!-- AgentComposer: collapsible floating bottom-right icon & prompt popover for driving the notebook live with local CLI or HTTP agents. -->
<script setup lang="ts">
import type { AgentProviderId } from "@jsnb/core";
import {
  ArrowUp,
  LoaderCircle,
  Minimize2,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
} from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { keysShown } from "../keyboard/keymap";
import { isMac } from "../keyboard/modes";
import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";

const agent = useAgentStore();
const dispatcher = useDispatcher();
const mac = isMac(navigator.userAgent);

const draft = ref("");
const input = ref<HTMLTextAreaElement | null>(null);

const running = computed(() => agent.state.running || agent.sending);
const activeTurn = computed(() => agent.state.turns.at(-1) ?? null);
const currentStep = computed(() => {
  const turn = activeTurn.value;
  if (turn?.status !== "running") return null;
  const runningStep = [...turn.steps].reverse().find((s) => s.status === "running");
  return runningStep ?? turn.steps.at(-1) ?? null;
});
const hasProvider = computed(() => agent.availableProviders.length > 0);
const shortcut = computed(() => keysShown("ui.agent.focus", mac));

watch(
  () => [agent.composerOpen, agent.focusNonce] as const,
  ([open]) => {
    if (!open) return;
    void nextTick(() => {
      input.value?.focus();
    });
  },
);

async function submit(): Promise<void> {
  const text = draft.value.trim();
  if (text === "" || running.value) return;
  draft.value = "";
  const ok = await agent.send(text);
  if (!ok) draft.value = text;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    agent.closeComposer();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void submit();
  }
}

function onProviderChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const value = target.value;
  const match = agent.availableProviders.find((p) => p.id === value);
  if (match !== undefined) {
    const id: AgentProviderId = match.id;
    agent.selectedProvider = id;
  }
}

function toggleScope(): void {
  agent.selectedScope = agent.selectedScope === "notebook" ? "workspace" : "notebook";
}

function openSettings(): void {
  agent.closeComposer();
  void dispatcher.dispatch("ui.settings.open", { query: "agent" });
}

function openAgentPanel(): void {
  void dispatcher.dispatch("ui.panel.open", { which: "agent" });
}
</script>

<template>
  <!-- Minimized floating launcher in the bottom-right corner -->
  <div
    v-if="!agent.composerOpen"
    data-part="agent-launcher"
    class="ui:pointer-events-none ui:sticky ui:inset-be-3 ui:z-20 ui:mt-4 ui:flex ui:w-full ui:justify-end ui:px-4"
  >
    <Tip label="Ask Nimbo Agent" :keys="shortcut" side="left">
      <button
        type="button"
        data-part="agent-fab"
        aria-label="Open Nimbo Agent"
        class="ui:shadow-lg ui:backdrop-blur-sm ui:pointer-events-auto ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-full ui:border ui:border-agent/40 ui:bg-sheet/95 ui:px-2.5 ui:py-2 ui:text-tiny ui:font-medium ui:text-fg ui:transition-colors ui:hover:border-agent ui:hover:bg-sheet"
        @click="agent.openComposer()"
      >
        <LoaderCircle
          v-if="running"
          class="ui:animate-spin ui:text-agent ui:block-4 ui:inline-4"
          aria-hidden="true"
        />
        <Sparkles v-else class="ui:text-agent ui:block-4 ui:inline-4" aria-hidden="true" />
        <span v-if="running" class="ui:max-w-48 ui:truncate ui:text-agent">
          {{ currentStep?.summary ?? "Agent working…" }}
        </span>
      </button>
    </Tip>
  </div>

  <!-- Expanded floating composer popover -->
  <div
    v-else
    data-part="agent-composer"
    class="ui:max-w-3xl ui:pointer-events-none ui:sticky ui:inset-be-3 ui:z-20 ui:mx-auto ui:mt-4 ui:flex ui:w-full ui:flex-col ui:gap-1.5 ui:px-4"
  >
    <div
      v-if="running"
      class="ui:shadow-sm ui:backdrop-blur-sm ui:pointer-events-auto ui:flex ui:items-center ui:gap-2 ui:self-center ui:rounded-full ui:border ui:border-agent/40 ui:bg-sheet/95 ui:px-3 ui:py-1 ui:text-tiny ui:text-fg"
    >
      <LoaderCircle
        class="ui:animate-spin ui:text-agent ui:block-3.5 ui:inline-3.5"
        aria-hidden="true"
      />
      <span class="ui:font-medium ui:text-agent">Agent working</span>
      <span class="ui:text-muted">·</span>
      <button
        type="button"
        class="ui:cursor-pointer ui:border-0 ui:bg-transparent ui:p-0 ui:text-tiny ui:text-fg-2 ui:hover:text-fg"
        @click="openAgentPanel"
      >
        {{ currentStep?.summary ?? "Thinking…" }}
      </button>
    </div>

    <div
      class="ui:rounded-panel ui:shadow-lg ui:pointer-events-auto ui:flex ui:flex-col ui:gap-1.5 ui:border ui:border-border ui:bg-sheet ui:p-2 ui:focus-within:border-agent/60"
    >
      <div class="ui:flex ui:items-end ui:gap-2">
        <Sparkles
          class="ui:ms-1 ui:mb-1.5 ui:shrink-0 ui:text-agent ui:block-4 ui:inline-4"
          aria-hidden="true"
        />
        <textarea
          ref="input"
          v-model="draft"
          rows="1"
          data-part="agent-prompt-input"
          aria-label="Ask Nimbo agent"
          :disabled="running"
          placeholder="Describe what to build, install, run, or debug in this notebook… (Enter to run, Esc to minimize)"
          class="ui:max-h-28 ui:flex-1 ui:resize-none ui:border-0 ui:bg-transparent ui:py-1 ui:font-sans ui:text-ui ui:text-fg ui:outline-none ui:placeholder:text-muted"
          @keydown="onKeydown"
        />
        <button
          v-if="running"
          type="button"
          data-part="agent-stop"
          aria-label="Stop agent"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-err/40 ui:bg-err/10 ui:px-2.5 ui:py-1 ui:text-tiny ui:font-medium ui:text-err ui:hover:bg-err/20"
          @click="agent.cancel()"
        >
          <Square class="ui:fill-current ui:block-3 ui:inline-3" aria-hidden="true" />
          Stop
        </button>
        <Tip v-else label="Send prompt to agent">
          <button
            type="button"
            data-part="agent-send"
            aria-label="Send prompt to agent"
            :disabled="draft.trim() === '' || !hasProvider"
            class="ui:text-white ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-agent ui:p-1.5 ui:disabled:cursor-not-allowed ui:disabled:opacity-40"
            @click="submit"
          >
            <ArrowUp class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </button>
        </Tip>
        <Tip label="Minimize" keys="Esc">
          <button
            type="button"
            data-part="agent-minimize"
            aria-label="Minimize agent prompt"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-1.5 ui:text-muted ui:hover:bg-well ui:hover:text-fg"
            @click="agent.closeComposer()"
          >
            <Minimize2 class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </button>
        </Tip>
      </div>

      <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-2 ui:px-1 ui:text-tiny ui:text-muted">
        <template v-if="hasProvider">
          <label class="ui:inline-flex ui:items-center ui:gap-1">
            <span class="ui:visually-hidden">Agent provider</span>
            <select
              data-part="agent-provider-select"
              :value="agent.selectedProvider ?? ''"
              :disabled="running"
              class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-fg"
              @change="onProviderChange"
            >
              <option v-for="p in agent.availableProviders" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
          </label>
          <button
            type="button"
            data-part="agent-scope-toggle"
            :disabled="running"
            :title="
              agent.selectedScope === 'notebook'
                ? 'Notebook-scoped: strict Nimbo MCP tools only (safe default)'
                : 'Workspace scope: agent may also edit workspace files and run shell tools'
            "
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-fg-2 ui:hover:text-fg"
            @click="toggleScope"
          >
            <ShieldCheck
              v-if="agent.selectedScope === 'notebook'"
              class="ui:text-ok ui:block-3 ui:inline-3"
              aria-hidden="true"
            />
            <Terminal v-else class="ui:text-warn ui:block-3 ui:inline-3" aria-hidden="true" />
            {{ agent.selectedScope === "notebook" ? "Notebook only" : "Full workspace" }}
          </button>
        </template>
        <template v-else>
          <span
            >No local agent CLI found (claude, agy, cursor, codex, gemini, grok, opencode).</span
          >
          <button
            type="button"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-fg ui:hover:bg-well"
            @click="openSettings"
          >
            <Settings class="ui:block-3 ui:inline-3" aria-hidden="true" />
            Configure HTTP endpoint
          </button>
        </template>

        <button
          v-if="agent.state.turns.length > 0"
          type="button"
          class="ui:ms-auto ui:cursor-pointer ui:border-0 ui:bg-transparent ui:p-0 ui:text-tiny ui:text-muted ui:hover:text-fg"
          @click="openAgentPanel"
        >
          {{ agent.state.turns.length }} {{ agent.state.turns.length === 1 ? "turn" : "turns" }} ·
          View log
        </button>
      </div>
    </div>
  </div>
</template>
