<!-- AgentTurnCard: memoized chat turn card with context pills, collapsible tool steps, plan approval action, and changed-cell diff jump pills. -->
<script setup lang="ts">
import type {
  AgentMention,
  AgentProviderId,
  AgentProviderInfo,
  AgentTurn,
  CellId,
} from "@jsnb/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  KeyRound,
  LoaderCircle,
  Play,
  RotateCcw,
  Undo2,
  X,
} from "@lucide/vue";
import { computed, ref } from "vue";

import type { CellDisplayMeta } from "../agent/cellMeta";
import ContextChip from "../agent/ContextChip.vue";
import SelectionPill from "../agent/SelectionPill.vue";
import { plural } from "../app/models";
import Tip from "../primitives/tooltip/Tip.vue";
import { renderAgentFallback } from "./agentMarkdown";
import ProviderIcon from "./ProviderIcon.vue";

const LIVE_EXPANDED_MAX_STEPS = 3;

const props = withDefaults(
  defineProps<{
    turn: AgentTurn;
    renderMarkdown: ((source: string) => string) | null;
    cellMetaById: ReadonlyMap<CellId, CellDisplayMeta>;
    diffSummaryById?: ReadonlyMap<CellId, string>;
    otherProviders: readonly AgentProviderInfo[];
    running: boolean;
    readOnly: boolean;
    pendingAction?: boolean;
    accepted?: boolean;
  }>(),
  {
    pendingAction: false,
    accepted: false,
  },
);

const emit = defineEmits<{
  jumpCell: [cell: CellId];
  openDiff: [cell: CellId];
  retryWithProvider: [provider: AgentProviderId];
  acceptTurn: [];
  revertTurn: [];
  implementPlan: [];
  openSecrets: [];
}>();

const runningStepsOverride = ref<boolean | null>(null);
const finishedStepsExpanded = ref(false);

// Memoize markdown HTML per (turn.id, turn.text, renderMarkdown) so typing or streaming other turns never re-parses.
let lastHtmlId = "";
let lastHtmlText = "";
let lastHtmlRenderer: ((source: string) => string) | null | undefined = undefined;
let lastHtmlValue = "";

const renderedHtml = computed(() => {
  const id = props.turn.id;
  const text = props.turn.text;
  const renderer = props.renderMarkdown;
  if (text === "") return "";
  if (id === lastHtmlId && text === lastHtmlText && renderer === lastHtmlRenderer) {
    return lastHtmlValue;
  }
  const html = renderer !== null ? renderer(text) : renderAgentFallback(text);
  lastHtmlId = id;
  lastHtmlText = text;
  lastHtmlRenderer = renderer;
  lastHtmlValue = html;
  return html;
});

const stepsExpanded = computed(() => {
  if (props.turn.status === "running") {
    if (runningStepsOverride.value !== null) return runningStepsOverride.value;
    return props.turn.steps.length <= LIVE_EXPANDED_MAX_STEPS;
  }
  return finishedStepsExpanded.value;
});

const lastStepSummary = computed(() => props.turn.steps.at(-1)?.summary ?? "");
const hasStepError = computed(() => props.turn.steps.some((step) => step.status === "error"));

const hasContextPills = computed(
  () =>
    props.turn.selection !== undefined ||
    (props.turn.mentions !== undefined && props.turn.mentions.length > 0),
);

const selectionCellLabel = computed(() => {
  const sel = props.turn.selection;
  if (sel === undefined) return undefined;
  return props.cellMetaById.get(sel.cell)?.label ?? sel.cell;
});

const changedCellChips = computed(() =>
  (props.turn.changedCells ?? []).map((cellId) => {
    const meta = props.cellMetaById.get(cellId);
    const diff = props.diffSummaryById?.get(cellId);
    return {
      cellId,
      label: meta?.label ?? cellId,
      cellType: meta?.type,
      hasError: meta?.hasError ?? false,
      detail: diff,
      title: meta !== undefined && meta.title !== "" ? `${meta.label}: ${meta.title}` : cellId,
    };
  }),
);

const primaryDiffCell = computed<CellId | null>(() => {
  const changed = props.turn.changedCells;
  if (changed === undefined || changed.length === 0) return null;
  const withPending = changed.find((id) => props.diffSummaryById?.has(id) === true);
  return withPending ?? changed[0] ?? null;
});

function formatEffortLabel(level: string): string {
  if (level === "") return "";
  if (level.toLowerCase() === "xhigh") return "XHigh";
  return `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;
}

function formatModeLabel(mode: AgentTurn["mode"]): string {
  if (mode === "plan") return "Plan";
  if (mode === "ask") return "Ask";
  return "";
}

function mentionDisplay(mention: AgentMention): {
  readonly key: string;
  readonly kind: AgentMention["kind"];
  readonly label: string;
  readonly detail?: string;
  readonly cellType?: CellDisplayMeta["type"];
  readonly hasError: boolean;
  readonly clickable: boolean;
  readonly cellId?: CellId;
} {
  if (mention.kind === "cell") {
    const meta = props.cellMetaById.get(mention.cell);
    return {
      key: `cell:${mention.cell}`,
      kind: "cell",
      label: meta?.tag ?? mention.cell,
      detail: meta?.title !== "" ? meta?.title : undefined,
      cellType: meta?.type,
      hasError: meta?.hasError ?? false,
      clickable: true,
      cellId: mention.cell,
    };
  }
  if (mention.kind === "errors") {
    return {
      key: "errors",
      kind: "errors",
      label: "@errors",
      hasError: false,
      clickable: false,
    };
  }
  if (mention.kind === "variable") {
    return {
      key: `variable:${mention.name}`,
      kind: "variable",
      label: `@${mention.name}`,
      hasError: false,
      clickable: false,
    };
  }
  return {
    key: `file:${mention.path}`,
    kind: "file",
    label: `@${mention.path}`,
    hasError: false,
    clickable: false,
  };
}

const turnMentions = computed(() => (props.turn.mentions ?? []).map(mentionDisplay));

function onMentionSelect(cellId: CellId | undefined): void {
  if (cellId !== undefined) emit("jumpCell", cellId);
}

function toggleSteps(): void {
  if (props.turn.status === "running") {
    runningStepsOverride.value = !stepsExpanded.value;
    return;
  }
  finishedStepsExpanded.value = !finishedStepsExpanded.value;
}

function onResponseClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const pill = target.closest("[data-jump-cell]");
  if (!(pill instanceof HTMLElement)) return;
  const id = pill.dataset.jumpCell;
  if (id !== undefined && id !== "") emit("jumpCell", id);
}
</script>

<template>
  <!-- eslint-disable vue/no-v-html -- agent replies are sanitized by DOMPurify (editor/render.ts) via agentMarkdown.ts -->
  <article
    data-part="agent-turn"
    :data-status="props.turn.status"
    :data-mode="props.turn.mode"
    class="ui:flex ui:flex-col ui:gap-1.5 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-2 ui:min-inline-0"
  >
    <div class="ui:flex ui:flex-col ui:gap-1 ui:min-inline-0">
      <div
        v-if="hasContextPills"
        data-part="agent-turn-context"
        class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:min-inline-0"
      >
        <SelectionPill
          v-if="props.turn.selection !== undefined"
          :selection="props.turn.selection"
          :cell-label="selectionCellLabel"
          size="xs"
          clickable
          @select="emit('jumpCell', props.turn.selection.cell)"
        />
        <ContextChip
          v-for="item in turnMentions"
          :key="item.key"
          :kind="item.kind"
          :label="item.label"
          :detail="item.detail"
          :cell-type="item.cellType"
          :has-error="item.hasError"
          :clickable="item.clickable"
          size="xs"
          @select="onMentionSelect(item.cellId)"
        />
      </div>

      <p
        data-part="agent-turn-prompt"
        class="ui:m-0 ui:text-tiny ui:font-medium ui:wrap-anywhere ui:whitespace-pre-wrap ui:text-fg ui:min-inline-0"
      >
        {{ props.turn.prompt }}
      </p>

      <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:min-inline-0">
        <span
          v-if="props.turn.mode === 'plan' || props.turn.mode === 'ask'"
          data-part="agent-turn-mode"
          class="ui:rounded-control ui:bg-client-soft ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:font-medium ui:text-client-text"
        >
          {{ formatModeLabel(props.turn.mode) }}
        </span>
        <span
          data-part="agent-turn-provider"
          class="ui:inline-flex ui:items-center ui:gap-1 ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
        >
          <ProviderIcon
            :provider="props.turn.provider"
            class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3"
          />
          <span>{{ props.turn.provider }}</span>
        </span>
        <span
          v-if="props.turn.model !== undefined && props.turn.model !== ''"
          class="ui:max-w-36 ui:truncate ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
          >{{ props.turn.model }}</span
        >
        <span
          v-if="props.turn.effort !== undefined && props.turn.effort !== ''"
          data-part="agent-turn-effort"
          class="ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
          >{{ formatEffortLabel(props.turn.effort) }}</span
        >
      </div>
    </div>

    <div v-if="props.turn.steps.length > 0" class="ui:flex ui:flex-col ui:gap-1 ui:min-inline-0">
      <button
        type="button"
        data-part="agent-steps-toggle"
        :aria-expanded="stepsExpanded"
        class="ui:inline-flex ui:w-fit ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-transparent ui:px-1 ui:py-0.5 ui:text-tiny ui:text-muted ui:max-inline-full ui:min-inline-0 ui:hover:bg-well ui:hover:text-fg"
        @click="toggleSteps"
      >
        <ChevronDown
          v-if="stepsExpanded"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <ChevronRight v-else class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
        <LoaderCircle
          v-if="props.turn.status === 'running'"
          class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3 ui:motion-safe:animate-spin"
          aria-hidden="true"
        />
        <X
          v-else-if="hasStepError"
          class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <Check v-else class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3" aria-hidden="true" />
        <span class="ui:shrink-0">{{ plural(props.turn.steps.length, "step") }}</span>
        <span
          v-if="props.turn.status === 'running' && !stepsExpanded && lastStepSummary !== ''"
          data-part="agent-steps-latest"
          class="ui:truncate ui:text-muted ui:min-inline-0"
        >
          · {{ lastStepSummary }}
        </span>
      </button>

      <ul
        v-if="stepsExpanded"
        data-part="agent-steps-list"
        class="ui:m-0 ui:ms-1 ui:flex ui:list-none ui:flex-col ui:gap-0.5 ui:border-s ui:border-border ui:p-0 ui:ps-2 ui:min-inline-0"
      >
        <li
          v-for="step in props.turn.steps"
          :key="step.id"
          data-part="agent-step"
          class="ui:flex ui:items-center ui:text-tiny ui:text-fg-2 ui:min-inline-0"
        >
          <Tip
            :label="step.detail ?? ''"
            :disabled="step.detail === undefined || step.detail === ''"
            side="top"
          >
            <span
              :tabindex="
                step.detail !== undefined && step.detail !== '' && step.cell === undefined
                  ? 0
                  : undefined
              "
              class="ui:inline-flex ui:items-center ui:gap-1.5 ui:max-inline-full ui:min-inline-0"
            >
              <LoaderCircle
                v-if="step.status === 'running'"
                class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3 ui:motion-safe:animate-spin"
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
                @click="emit('jumpCell', step.cell)"
              >
                {{ step.summary }}
              </button>
              <span v-else class="ui:truncate">{{ step.summary }}</span>
            </span>
          </Tip>
        </li>
      </ul>
    </div>

    <div
      v-if="props.turn.text !== ''"
      data-part="agent-response"
      class="ui:prose ui:text-tiny ui:max-inline-full ui:min-inline-0"
      @click="onResponseClick"
      v-html="renderedHtml"
    />

    <div
      v-if="props.turn.error !== undefined"
      data-part="agent-error"
      class="ui:flex ui:flex-col ui:gap-1.5 ui:rounded-control ui:border ui:border-err/40 ui:bg-err/10 ui:px-2 ui:py-1.5 ui:text-tiny ui:text-err ui:min-inline-0"
    >
      <p class="ui:m-0 ui:wrap-anywhere ui:whitespace-pre-wrap ui:min-inline-0">
        {{ props.turn.error }}
      </p>
      <div
        v-if="!props.running && !props.readOnly && props.otherProviders.length > 0"
        class="ui:flex ui:flex-wrap ui:gap-1"
      >
        <button
          v-for="other in props.otherProviders"
          :key="other.id"
          type="button"
          data-part="agent-retry-provider"
          :data-provider="other.id"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-err/40 ui:bg-ground ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg ui:hover:border-agent/60 ui:hover:text-agent"
          @click="emit('retryWithProvider', other.id)"
        >
          <RotateCcw class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
          Retry with {{ other.name }}
        </button>
      </div>
    </div>

    <div
      v-if="props.turn.missingSecrets && props.turn.missingSecrets.length > 0"
      class="ui:flex ui:flex-wrap ui:gap-1"
    >
      <button
        v-for="name in props.turn.missingSecrets"
        :key="name"
        type="button"
        class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-warn/50 ui:bg-warn/10 ui:px-2 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-fg ui:hover:bg-warn/20"
        @click="emit('openSecrets')"
      >
        <KeyRound class="ui:text-warn ui:block-3 ui:inline-3" aria-hidden="true" />
        Add secret {{ name }}
      </button>
    </div>

    <div
      v-if="!props.readOnly && props.turn.mode === 'plan' && props.turn.status === 'ok'"
      class="ui:flex ui:items-center ui:gap-1.5 ui:pt-0.5"
    >
      <button
        type="button"
        data-part="implement-plan"
        :disabled="props.running"
        class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-agent ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fill-fg ui:focus-on-fill ui:hover:opacity-90 ui:disabled:cursor-default ui:disabled:opacity-50"
        @click="emit('implementPlan')"
      >
        <Play class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
        Implement plan
      </button>
    </div>

    <div v-if="props.turn.reverted === true" class="ui:flex ui:items-center ui:gap-1.5 ui:pt-0.5">
      <span
        data-part="agent-turn-reverted"
        class="ui:inline-flex ui:items-center ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-muted"
      >
        Reverted
      </span>
    </div>

    <div
      v-else-if="!props.readOnly && props.turn.status !== 'running' && changedCellChips.length > 0"
      class="ui:flex ui:flex-col ui:gap-1.5 ui:pt-0.5"
    >
      <div data-part="agent-changed-cells" class="ui:flex ui:flex-wrap ui:items-center ui:gap-1">
        <ContextChip
          v-for="chip in changedCellChips"
          :key="chip.cellId"
          kind="cell"
          :label="chip.label"
          :detail="chip.detail"
          :cell-type="chip.cellType"
          :has-error="chip.hasError"
          :title="chip.title"
          size="xs"
          clickable
          @select="emit('jumpCell', chip.cellId)"
        />
      </div>

      <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-1.5">
        <button
          type="button"
          data-part="agent-accept-turn"
          :disabled="props.running || props.pendingAction || props.accepted"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-ok/40 ui:bg-ok-soft ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-ok-text ui:hover:border-ok ui:disabled:cursor-default ui:disabled:opacity-50"
          @click="emit('acceptTurn')"
        >
          <Check class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
          {{ props.accepted ? "Accepted" : "Accept all" }}
        </button>
        <button
          type="button"
          data-part="agent-revert-turn"
          :disabled="props.running || props.pendingAction"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-err/50 ui:hover:text-err ui:disabled:cursor-default ui:disabled:opacity-50"
          @click="emit('revertTurn')"
        >
          <Undo2 class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
          Undo turn
        </button>
        <button
          v-if="primaryDiffCell !== null"
          type="button"
          data-part="agent-diff-turn"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-agent/60 ui:hover:text-fg"
          @click="emit('openDiff', primaryDiffCell)"
        >
          <FileDiff class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
          Diff
        </button>
      </div>
    </div>

    <div
      v-if="props.turn.status === 'running'"
      data-part="agent-working"
      role="status"
      aria-live="polite"
      class="ui:flex ui:items-center ui:gap-1.5 ui:pt-0.5 ui:text-tiny ui:text-muted"
    >
      <span class="ui:inline-flex ui:items-center ui:gap-0.5" aria-hidden="true">
        <span
          data-part="agent-working-dot"
          class="ui:shrink-0 ui:rounded-pill ui:bg-agent ui:opacity-70 ui:block-1 ui:inline-1 ui:motion-safe:animate-agent-dot-1 ui:motion-safe:opacity-28"
        />
        <span
          data-part="agent-working-dot"
          class="ui:shrink-0 ui:rounded-pill ui:bg-agent ui:opacity-70 ui:block-1 ui:inline-1 ui:motion-safe:animate-agent-dot-2 ui:motion-safe:opacity-28"
        />
        <span
          data-part="agent-working-dot"
          class="ui:shrink-0 ui:rounded-pill ui:bg-agent ui:opacity-70 ui:block-1 ui:inline-1 ui:motion-safe:animate-agent-dot-3 ui:motion-safe:opacity-28"
        />
      </span>
      <span>{{
        props.turn.steps.length === 0 && props.turn.text === "" ? "Thinking" : "Working"
      }}</span>
    </div>
  </article>
</template>
