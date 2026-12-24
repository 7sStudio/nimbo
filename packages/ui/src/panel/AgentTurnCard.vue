<!-- AgentTurnCard: one exchange: what was asked, what the agent is doing on one line, its short answer, and the cells it changed to keep or undo. -->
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
  ChevronRight,
  History,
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
import IconButton from "../primitives/icon-button/IconButton.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import { renderAgentFallback } from "./agentMarkdown";
import ProviderIcon from "./ProviderIcon.vue";
import { rowAction, wordButton } from "./rows";

/** An answer longer than this beside changed cells is folded: the cells say what was done. */
const LONG_ANSWER = 280;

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
    /** The turn went to another provider than the one before it. */
    showProvider?: boolean;
  }>(),
  {
    pendingAction: false,
    accepted: false,
    showProvider: false,
  },
);

const emit = defineEmits<{
  jumpCell: [cell: CellId];
  openDiff: [cell: CellId];
  retryWithProvider: [provider: AgentProviderId];
  acceptTurn: [];
  revertTurn: [];
  /** Shows the notebook as it was before this message, to go back to it. */
  goBack: [version: number];
  implementPlan: [];
  openSecrets: [];
}>();

const stepsExpanded = ref(false);
const answerExpanded = ref(false);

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

const workingDots = [
  "ui:motion-safe:animate-agent-dot-1",
  "ui:motion-safe:animate-agent-dot-2",
  "ui:motion-safe:animate-agent-dot-3",
];
const isRunning = computed(() => props.turn.status === "running");
const hasChanges = computed(() => (props.turn.changedCells ?? []).length > 0);
/** "Done." beside the changed cells says nothing more. */
const showAnswer = computed(
  () => props.turn.text !== "" && !(hasChanges.value && /^\W*done\W*$/iu.test(props.turn.text)),
);
const answerFolds = computed(
  () => hasChanges.value && !isRunning.value && props.turn.text.length > LONG_ANSWER,
);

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

/** A changed cell opens its diff while its edit waits for review, else the cell. */
function openChanged(cell: CellId): void {
  if (props.diffSummaryById?.has(cell) === true) emit("openDiff", cell);
  else emit("jumpCell", cell);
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
    class="ui:flex ui:flex-col ui:gap-1.5 ui:min-inline-0"
  >
    <div
      class="ui:group/row ui:relative ui:flex ui:flex-col ui:gap-1 ui:rounded-card ui:bg-well ui:px-2.5 ui:py-1.5 ui:min-inline-0"
    >
      <IconButton
        v-if="props.turn.before !== undefined && !isRunning"
        label="Before This Message"
        detail="Compare or go back"
        side="top"
        data-part="agent-go-back"
        :class="[
          'ui:absolute ui:inset-e-1 ui:inset-bs-1 ui:bg-well ui:block-6 ui:inline-6',
          rowAction,
        ]"
        @click="emit('goBack', props.turn.before)"
      >
        <History class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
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

      <span
        v-if="props.turn.mode === 'plan' || props.turn.mode === 'ask'"
        data-part="agent-turn-mode"
        class="ui:text-tiny ui:text-muted"
        >{{ props.turn.mode === "plan" ? "Plan" : "Ask" }}</span
      >
      <p
        data-part="agent-turn-prompt"
        class="ui:m-0 ui:text-ui ui:wrap-anywhere ui:whitespace-pre-wrap ui:text-fg ui:min-inline-0"
      >
        {{ props.turn.prompt }}
      </p>
    </div>

    <span
      v-if="props.showProvider"
      data-part="agent-turn-provider"
      class="ui:inline-flex ui:items-center ui:gap-1 ui:px-1 ui:text-tiny ui:text-muted"
    >
      <ProviderIcon :provider="props.turn.provider" class="ui:shrink-0 ui:block-3 ui:inline-3" />
      {{ props.turn.model ?? props.turn.provider }}
    </span>

    <div
      v-if="isRunning || props.turn.steps.length > 0"
      class="ui:flex ui:flex-col ui:gap-1 ui:min-inline-0"
    >
      <button
        type="button"
        data-part="agent-steps-toggle"
        :aria-expanded="stepsExpanded"
        :disabled="props.turn.steps.length === 0"
        :class="[
          'ui:inline-flex ui:w-fit ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border-0 ui:bg-transparent ui:px-1 ui:text-tiny ui:text-muted ui:block-5 ui:max-inline-full ui:min-inline-0 ui:enabled:hover:text-fg ui:disabled:cursor-default',
          isRunning ? 'ui:text-fg-2' : '',
        ]"
        @click="stepsExpanded = !stepsExpanded"
      >
        <span
          v-if="isRunning"
          data-part="agent-working"
          role="status"
          aria-live="polite"
          class="ui:inline-flex ui:shrink-0 ui:items-center ui:gap-0.5"
        >
          <span class="ui:visually-hidden">Working</span>
          <span
            v-for="dot in workingDots"
            :key="dot"
            data-part="agent-working-dot"
            aria-hidden="true"
            :class="[
              'ui:shrink-0 ui:rounded-pill ui:bg-agent ui:opacity-70 ui:block-1 ui:inline-1 ui:motion-safe:opacity-28',
              dot,
            ]"
          />
        </span>
        <X
          v-else-if="hasStepError"
          class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <span class="ui:truncate" data-part="agent-steps-latest">{{
          isRunning
            ? lastStepSummary === ""
              ? "Thinking"
              : lastStepSummary
            : plural(props.turn.steps.length, "step")
        }}</span>
        <ChevronRight
          v-if="props.turn.steps.length > 0"
          :class="[
            'ui:shrink-0 ui:opacity-60 ui:block-3 ui:inline-3',
            stepsExpanded ? 'ui:rotate-90' : '',
          ]"
          aria-hidden="true"
        />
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

    <div v-if="showAnswer" class="ui:flex ui:flex-col ui:items-start ui:min-inline-0">
      <div
        data-part="agent-response"
        :class="[
          'ui:prose ui:px-1 ui:text-ui ui:max-inline-full ui:min-inline-0',
          answerFolds && !answerExpanded ? 'ui:line-clamp-3' : '',
        ]"
        @click="onResponseClick"
        v-html="renderedHtml"
      />
      <button
        v-if="answerFolds"
        type="button"
        data-part="agent-response-more"
        :aria-expanded="answerExpanded"
        :class="[wordButton, 'ui:text-muted']"
        @click="answerExpanded = !answerExpanded"
      >
        {{ answerExpanded ? "Less" : "More" }}
      </button>
    </div>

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

    <span
      v-if="props.turn.reverted === true"
      data-part="agent-turn-reverted"
      class="ui:px-1 ui:text-tiny ui:text-muted"
    >
      Undone
    </span>
    <div
      v-else-if="!props.readOnly && !isRunning && hasChanges"
      class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:px-1"
    >
      <span
        data-part="agent-changed-cells"
        class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:min-inline-0"
      >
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
          @select="openChanged(chip.cellId)"
        />
      </span>
      <span class="ui:ms-auto ui:flex ui:items-center">
        <IconButton
          v-if="!props.accepted"
          label="Keep Changes"
          side="top"
          data-part="agent-accept-turn"
          :disabled="props.running || props.pendingAction"
          class="ui:block-6 ui:inline-6"
          @click="emit('acceptTurn')"
        >
          <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Undo Changes"
          side="top"
          data-part="agent-revert-turn"
          :disabled="props.running || props.pendingAction"
          class="ui:block-6 ui:inline-6"
          @click="emit('revertTurn')"
        >
          <Undo2 class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </IconButton>
      </span>
    </div>
  </article>
</template>
