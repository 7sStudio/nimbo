<!-- AgentView: the chat that drives the notebook with a local CLI or an HTTP agent: the turns, the edits other agents
     left to review, and the composer under them. -->
<script setup lang="ts">
import type { AgentProviderId, AgentTurn, CellId } from "@jsnb/core";
import { isEditOfTurn } from "@jsnb/core";
import { Settings, SquarePen } from "@lucide/vue";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";

import type { CellDisplayMeta } from "../agent/cellMeta";
import { cellDisplayMeta } from "../agent/cellMeta";
import { runsOff } from "../app/useShell";
import { pendingEdit } from "../cells/agentEdit";
import { useCellNames } from "../cells/names";
import { useDispatcher } from "../commands/dispatch";
import { remPx } from "../composables/useResize";
import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import { useNotebookStore } from "../store/notebook";
import { useUiStore } from "../store/ui";
import AgentComposer from "./agent/AgentComposer.vue";
import AgentOutsideEdits from "./agent/AgentOutsideEdits.vue";
import AgentQuickActions from "./agent/AgentQuickActions.vue";
import { diffLineSummary } from "./agent/diffSummary";
import AgentTurnCard from "./AgentTurnCard.vue";
import { loadAgentMarkdown } from "./agentMarkdown";
import ViewHead from "./ViewHead.vue";

const headButton =
  "ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-6 ui:inline-6 ui:hover:bg-well ui:hover:text-fg";

const dispatcher = useDispatcher();
const agent = useAgentStore();
const store = useNotebookStore();
const ui = useUiStore();
const names = useCellNames();

const composer = ref<{ clear: () => void } | null>(null);
const renderMarkdown = shallowRef<((source: string) => string) | null>(null);
void loadAgentMarkdown().then((loaded) => {
  renderMarkdown.value = loaded;
});

const turns = computed(() => agent.state.turns);
const running = computed(() => agent.state.running || agent.sending);
const readOnly = computed(() => runsOff(store));
const canSend = computed(
  () => !running.value && !readOnly.value && agent.availableProviders.length > 0,
);

const cellMetaById = computed<ReadonlyMap<CellId, CellDisplayMeta>>(
  () =>
    new Map(
      store.cellsInOrder.map((cell, at) => {
        const problems = store.mirror.diagnostics.get(cell.id)?.length ?? 0;
        const failed = store.lastExecutionOf(cell.id)?.error !== undefined;
        const meta = cellDisplayMeta(cell, at + 1, names.value.get(cell.id), problems);
        return [cell.id, failed ? { ...meta, hasError: true } : meta];
      }),
    ),
);

const diffSummaryById = computed<ReadonlyMap<CellId, string>>(() => {
  const map = new Map<CellId, string>();
  for (const cell of store.cellsInOrder) {
    const edit = pendingEdit(cell.meta);
    if (edit === null) continue;
    const summary = diffLineSummary(edit.review.previousSource, cell.source);
    if (summary !== "") map.set(cell.id, summary);
  }
  return map;
});

/** The cells of `turn` whose edit still waits for review and is the turn's own, not one made outside the chat since. */
function openCells(turn: AgentTurn): readonly CellId[] {
  if (turn.reverted === true) return [];
  return (turn.changedCells ?? []).filter((id) => {
    const cell = store.byId.get(id);
    const edit = cell === undefined ? null : pendingEdit(cell.meta);
    return edit !== null && isEditOfTurn(turn, edit);
  });
}
const inTurns = computed(() => new Set(turns.value.flatMap(openCells)));

// The timeline follows the newest words until the user scrolls away from them.
const timeline = ref<HTMLElement | null>(null);
const following = ref(true);
const isNearBottom = (el: HTMLElement): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= 3 * remPx();

function onTimelineScroll(): void {
  if (timeline.value !== null) following.value = isNearBottom(timeline.value);
}

function scrollToBottom(): void {
  following.value = true;
  void nextTick(() => {
    if (timeline.value !== null) timeline.value.scrollTop = timeline.value.scrollHeight;
  });
}

onMounted(scrollToBottom);
watch(
  () => {
    const last = turns.value.at(-1);
    return `${String(turns.value.length)}:${String(last?.steps.length ?? 0)}:${String(last?.text.length ?? 0)}:${last?.status ?? ""}`;
  },
  () => {
    const el = timeline.value;
    if (following.value && (el === null || isNearBottom(el))) scrollToBottom();
  },
);

function resetConversation(): void {
  composer.value?.clear();
  agent.clearQueue();
  agent.clearPinnedSelection();
  void agent.reset();
}

function retryWithProvider(turn: AgentTurn, provider: AgentProviderId): void {
  if (running.value) return;
  agent.selectedProvider = provider;
  agent.selectedModel = null;
  scrollToBottom();
  void agent.send(turn.prompt, {
    ...(turn.cell === undefined ? {} : { cell: turn.cell }),
    ...(turn.selection === undefined ? {} : { selection: turn.selection }),
    ...(turn.mentions === undefined ? {} : { mentions: turn.mentions }),
    ...(turn.mode === undefined ? {} : { mode: turn.mode }),
    provider,
    model: null,
    effort: null,
  });
}

function implementPlan(): void {
  if (!canSend.value) return;
  agent.setMode("agent");
  scrollToBottom();
  void agent.send("Implement the approved plan above.", { mode: "agent" });
}

const pendingTurn = ref<string | null>(null);
const isTurnAccepted = (turn: AgentTurn): boolean =>
  (turn.changedCells ?? []).length > 0 && openCells(turn).length === 0;

/** Keeps or undoes a turn's changes, one turn at a time. */
async function settleTurn(id: string, how: "keep" | "undo"): Promise<void> {
  if (pendingTurn.value !== null) return;
  pendingTurn.value = id;
  try {
    if (how === "undo") await agent.revertTurn(id);
    else await agent.acceptTurn(id);
  } finally {
    pendingTurn.value = null;
  }
}

function openDiff(cell: CellId): void {
  ui.select(cell);
  void dispatcher.dispatch("ui.cell.agentDiff");
}

function jumpCell(cell: string | undefined): void {
  if (cell !== undefined) void dispatcher.dispatch("ui.select", { cell });
}
</script>

<template>
  <ViewHead id="side-title" title="Agent" region="side">
    <span class="ui:ms-auto ui:flex ui:items-center ui:gap-0.5">
      <Tip
        v-if="(turns.length > 0 || agent.queuedPrompts.length > 0) && !running"
        label="New Chat"
        side="bottom"
      >
        <button
          type="button"
          data-part="agent-reset"
          aria-label="New conversation"
          :class="headButton"
          @click="resetConversation"
        >
          <SquarePen class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
      <Tip label="Agent settings" side="bottom">
        <button
          type="button"
          data-part="agent-settings"
          aria-label="Agent settings"
          :class="headButton"
          @click="dispatcher.dispatch('ui.settings.open', { query: 'agent' })"
        >
          <Settings class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
    </span>
  </ViewHead>

  <div class="ui:flex ui:flex-1 ui:flex-col ui:overflow-hidden ui:min-block-0 ui:min-inline-0">
    <div
      ref="timeline"
      data-part="agent-timeline"
      class="ui:flex ui:flex-1 ui:flex-col ui:gap-2.5 ui:overflow-y-auto ui:px-2.5 ui:py-2.5 ui:min-block-0 ui:min-inline-0"
      @scroll="onTimelineScroll"
    >
      <div v-if="turns.length > 0" class="ui:flex ui:flex-col ui:gap-4 ui:min-inline-0">
        <AgentTurnCard
          v-for="(turn, at) in turns"
          :key="turn.id"
          :turn="turn"
          :render-markdown="renderMarkdown"
          :cell-meta-by-id="cellMetaById"
          :diff-summary-by-id="diffSummaryById"
          :other-providers="agent.availableProviders.filter((p) => p.id !== turn.provider)"
          :show-provider="turns[at - 1]?.provider !== turn.provider && at > 0"
          :running="running"
          :read-only="readOnly"
          :pending-action="pendingTurn === turn.id"
          :accepted="isTurnAccepted(turn)"
          @jump-cell="jumpCell"
          @open-diff="openDiff"
          @retry-with-provider="(provider) => retryWithProvider(turn, provider)"
          @accept-turn="settleTurn(turn.id, 'keep')"
          @revert-turn="settleTurn(turn.id, 'undo')"
          @go-back="
            (version) => dispatcher.dispatch('ui.history.diff', { version, against: 'now' })
          "
          @implement-plan="implementPlan"
          @open-secrets="dispatcher.dispatch('ui.panel.open', { which: 'secrets' })"
        />
      </div>
      <div
        v-else
        class="ui:flex ui:flex-1 ui:flex-col ui:items-start ui:justify-center ui:gap-2 ui:px-1 ui:py-4 ui:text-tiny ui:text-muted"
      >
        <AgentQuickActions
          v-if="!readOnly"
          :cell-meta-by-id="cellMetaById"
          :disabled="!canSend"
          @sending="scrollToBottom"
        />
      </div>

      <AgentOutsideEdits :in-turns="inTurns" />
    </div>

    <AgentComposer
      ref="composer"
      :cell-meta-by-id="cellMetaById"
      :running="running"
      :read-only="readOnly"
      @sending="scrollToBottom"
      @reset="resetConversation"
    />
  </div>
</template>
