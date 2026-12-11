<!-- AgentView: live agent conversation & tool-call steps, missing secret handoff, and pending agent edits to review. -->
<script setup lang="ts">
import { Check, KeyRound, LoaderCircle, RotateCcw, Sparkles, Square, X } from "@lucide/vue";
import { computed } from "vue";

import { plural } from "../app/models";
import { linesOf, overOf, pendingEdit, whenOf, whoOf } from "../cells/agentEdit";
import { useCellNames } from "../cells/names";
import { useDispatcher } from "../commands/dispatch";
import { useAgentStore } from "../store/agent";
import { useNotebookStore } from "../store/notebook";
import { useUiStore } from "../store/ui";
import ViewHead from "./ViewHead.vue";
import { note, rowAction, rowButton, wordButton } from "./rows";

const dispatcher = useDispatcher();
const agent = useAgentStore();
const store = useNotebookStore();
const ui = useUiStore();
const names = useCellNames();

const turns = computed(() => agent.state.turns);
const running = computed(() => agent.state.running || agent.sending);

const rows = computed(() =>
  store.cellsInOrder.flatMap((cell, at) => {
    const edit = pendingEdit(cell.meta);
    if (edit === null) return [];
    const when = whenOf(edit.at);
    return [
      {
        id: cell.id,
        number: at + 1,
        name: names.value.get(cell.id) ?? "",
        lines: linesOf(edit.review.lines),
        who: whoOf(edit),
        how: [overOf(edit), when].filter((part) => part !== "").join(", "),
      },
    ];
  }),
);
const writes = computed(() => dispatcher.available("cell.markReviewed", { cell: "c_000000" }));
const action = [wordButton, rowAction, "ui:group-data-current/row:opacity-100"];

function act(cell: string, id: string): void {
  ui.select(cell);
  void dispatcher.dispatch(id);
}

function jumpCell(cell: string | undefined): void {
  if (cell !== undefined) void dispatcher.dispatch("ui.select", { cell });
}

function openSecrets(): void {
  void dispatcher.dispatch("ui.panel.open", { which: "secrets" });
}
</script>

<template>
  <ViewHead id="side-title" title="Agent" region="side" />
  <div
    class="ui:flex ui:flex-1 ui:flex-col ui:gap-2 ui:overflow-y-auto ui:px-2 ui:pb-3 ui:min-block-0"
  >
    <!-- Live conversation & steps -->
    <section class="ui:flex ui:flex-col ui:gap-2">
      <div class="ui:flex ui:items-center ui:gap-1.5 ui:px-0.5">
        <Sparkles class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        <span class="ui:text-tiny ui:font-semibold ui:text-fg">Live Session</span>
        <div class="ui:ms-auto ui:flex ui:items-center ui:gap-1">
          <button
            v-if="running"
            type="button"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-err/40 ui:bg-err/10 ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-err"
            @click="agent.cancel()"
          >
            <Square class="ui:fill-current ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
            Stop
          </button>
          <button
            v-if="turns.length > 0 && !running"
            type="button"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-muted ui:hover:text-fg"
            @click="agent.reset()"
          >
            <RotateCcw class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
            New
          </button>
        </div>
      </div>

      <div v-if="turns.length > 0" class="ui:flex ui:flex-col ui:gap-2.5">
        <article
          v-for="turn in turns"
          :key="turn.id"
          data-part="agent-turn"
          class="ui:flex ui:flex-col ui:gap-1.5 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-2"
        >
          <div class="ui:flex ui:items-baseline ui:justify-between ui:gap-2">
            <p class="ui:m-0 ui:text-tiny ui:font-medium ui:text-fg">{{ turn.prompt }}</p>
            <span class="ui:shrink-0 ui:font-mono ui:text-tiny ui:text-muted">{{
              turn.provider
            }}</span>
          </div>

          <ul
            v-if="turn.steps.length > 0"
            class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:gap-0.5 ui:p-0"
          >
            <li
              v-for="step in turn.steps"
              :key="step.id"
              class="ui:flex ui:items-center ui:gap-1.5 ui:text-tiny ui:text-fg-2"
            >
              <LoaderCircle
                v-if="step.status === 'running'"
                class="ui:shrink-0 ui:animate-spin ui:text-agent ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <Check
                v-else-if="step.status === 'ok'"
                class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <X v-else class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3" aria-hidden="true" />
              <button
                v-if="step.cell !== undefined"
                type="button"
                class="ui:cursor-pointer ui:truncate ui:border-0 ui:bg-transparent ui:p-0 ui:text-start ui:text-tiny ui:text-fg-2 ui:hover:text-fg ui:hover:underline"
                @click="jumpCell(step.cell)"
              >
                {{ step.summary }}
              </button>
              <span v-else class="ui:truncate">{{ step.summary }}</span>
            </li>
          </ul>

          <p
            v-if="turn.text !== ''"
            class="ui:leading-relaxed ui:m-0 ui:text-tiny ui:whitespace-pre-wrap ui:text-fg-2"
          >
            {{ turn.text }}
          </p>
          <p v-if="turn.error !== undefined" class="ui:m-0 ui:text-tiny ui:text-err">
            {{ turn.error }}
          </p>
          <div
            v-if="turn.missingSecrets && turn.missingSecrets.length > 0"
            class="ui:flex ui:flex-wrap ui:gap-1"
          >
            <button
              v-for="name in turn.missingSecrets"
              :key="name"
              type="button"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-warn/50 ui:bg-warn/10 ui:px-2 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-fg ui:hover:bg-warn/20"
              @click="openSecrets"
            >
              <KeyRound class="ui:text-warn ui:block-3 ui:inline-3" aria-hidden="true" />
              Add secret {{ name }}
            </button>
          </div>
        </article>
      </div>
      <p v-else :class="note">Use the prompt bar below (or ⌘L) to build or debug with an agent.</p>
    </section>

    <!-- Pending edits to review -->
    <section class="ui:flex ui:flex-col ui:gap-1 ui:border-t ui:border-border ui:pt-2">
      <div v-if="rows.length > 0" class="ui:flex ui:items-center ui:gap-2 ui:px-0.5 ui:block-7">
        <span class="ui:font-semibold">{{ plural(rows.length, "edit") }} to review</span>
        <button
          type="button"
          :aria-pressed="ui.filter === 'agentEdits'"
          :class="[wordButton, 'ui:ms-auto ui:aria-pressed:bg-sheet']"
          @click="dispatcher.dispatch('ui.filter.agentEdits')"
        >
          Show only these
        </button>
      </div>
      <ul aria-label="Agent edits to review" class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0">
        <li
          v-for="row in rows"
          :key="row.id"
          :data-current="ui.selected === row.id ? '' : undefined"
          class="ui:group/row ui:flex ui:flex-col"
        >
          <button
            type="button"
            :aria-current="ui.selected === row.id ? 'true' : undefined"
            :class="[rowButton, 'ui:items-start ui:py-1 ui:block-auto']"
            @click="dispatcher.dispatch('ui.select', { cell: row.id })"
          >
            <span
              class="ui:shrink-0 ui:text-end ui:font-mono ui:text-tiny ui:text-muted ui:inline-4"
              >{{ row.number }}</span
            >
            <span class="ui:flex ui:flex-col ui:min-inline-0">
              <span class="ui:ellipsis ui:font-mono ui:text-fg">{{ row.name }}</span>
              <span class="ui:text-tiny ui:font-normal ui:text-fg-2" data-part="lines">{{
                row.lines
              }}</span>
              <span class="ui:text-tiny ui:font-normal ui:text-muted" data-part="edit"
                ><span class="ui:text-agent">{{ row.who }}</span> {{ row.how }}</span
              >
            </span>
          </button>
          <span v-if="writes" class="ui:flex ui:gap-1 ui:ps-6.5 ui:pbe-1">
            <button
              type="button"
              :class="action"
              :aria-label="`Mark the edit of cell ${String(row.number)} reviewed`"
              @click="act(row.id, 'cell.markReviewed')"
            >
              Mark reviewed
            </button>
            <button
              type="button"
              :class="action"
              :aria-label="`Revert the edit of cell ${String(row.number)}`"
              @click="act(row.id, 'ui.cell.revert')"
            >
              Revert
            </button>
            <button
              type="button"
              :class="action"
              :aria-label="`Open the full diff of cell ${String(row.number)}`"
              @click="act(row.id, 'ui.cell.agentDiff')"
            >
              Full diff
            </button>
          </span>
        </li>
      </ul>
      <p v-if="rows.length === 0" :class="note">No pending edits</p>
    </section>
  </div>
</template>
