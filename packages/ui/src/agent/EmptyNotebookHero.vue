<!-- EmptyNotebookHero: shown on empty or single-blank notebooks to generate a full runnable notebook from a prompt. -->
<script setup lang="ts">
import { Sparkles } from "@lucide/vue";

import { keyWords } from "../keyboard/keymap";
import { isMac } from "../keyboard/modes";
import { useAgentStore } from "../store/agent";

const agent = useAgentStore();
const agentShortcut = keyWords(
  "Mod+L",
  typeof navigator !== "undefined" && isMac(navigator.userAgent),
);

const starters: readonly { readonly title: string; readonly prompt: string }[] = [
  {
    title: "SQL + Interactive Chart Dashboard",
    prompt:
      "Create an interactive dashboard notebook with a Mermaid architecture diagram, a server SQLite table using sql.from() with realistic SaaS order data, reactive slider & category dropdown controls, and a live SVG bar chart that updates when the controls change. Run all cells and verify zero errors.",
  },
  {
    title: "React JSX Interactive Widget",
    prompt:
      "Install react and react-dom if needed, build a server cell exporting sample metrics data, and a client cell returning an interactive React JSX component with search filter and sorting. Run all cells and verify it renders cleanly.",
  },
  {
    title: "HTTP API Explorer",
    prompt:
      "Build a server cell that fetches a public JSON API (or realistic mock response) and renders it with display.http(), plus a client cell summarizing the results in a chart. Run and verify zero errors.",
  },
  {
    title: "Server ↔ Client RPC Playground",
    prompt:
      "Create a clean starter notebook demonstrating a typed server export function, a client cell calling it over the RPC bridge with reactive inputs, and a markdown explanation with a Mermaid flowchart. Run all cells.",
  },
];

function runStarter(prompt: string): void {
  agent.openPanel();
  if (agent.availableProviders.length === 0) return;
  void agent.send(prompt);
}
</script>

<template>
  <section
    data-part="empty-notebook-hero"
    class="ui:mx-auto ui:mt-2 ui:mb-4 ui:flex ui:max-w-3xl ui:flex-col ui:gap-3 ui:rounded-card ui:border ui:border-agent/25 ui:bg-sheet ui:p-4"
  >
    <div class="ui:flex ui:items-center ui:gap-2">
      <Sparkles class="ui:text-agent ui:block-4 ui:inline-4" aria-hidden="true" />
      <h2 class="ui:m-0 ui:text-ui ui:font-semibold ui:text-fg">
        Generate this notebook with Nimbo Agent
      </h2>
    </div>
    <p class="ui:m-0 ui:text-tiny ui:text-fg-2">
      Pick a starter below or open the Agent panel ({{ agentShortcut }}) to build, run, and debug
      cells live.
    </p>
    <div class="ui:grid ui:grid-cols-1 ui:gap-2 ui:sm:grid-cols-2">
      <button
        v-for="item in starters"
        :key="item.title"
        type="button"
        :disabled="agent.state.running || agent.sending"
        class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-3 ui:py-2 ui:text-start ui:text-tiny ui:font-medium ui:text-fg ui:hover:border-agent/50 ui:hover:bg-well ui:disabled:opacity-50"
        @click="runStarter(item.prompt)"
      >
        {{ item.title }}
      </button>
    </div>
  </section>
</template>
