<!-- AgentComposer: where a prompt is written: its context, the text with its / commands and @ mentions, the mode, the
     model, and send, which queues while a turn runs. A view-only page shows none of it but keeps the draft. -->
<script setup lang="ts">
import type { AgentMode, AgentProviderId, AgentSelection, CellId } from "@jsnb/core";
import { ArrowUp, AtSign, Layers, Settings, Square, X } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { CellDisplayMeta } from "../../agent/cellMeta";
import { formatSelectionRange } from "../../agent/cellMeta";
import ContextChip from "../../agent/ContextChip.vue";
import SelectionPill from "../../agent/SelectionPill.vue";
import { plural } from "../../app/models";
import { useDispatcher } from "../../commands/dispatch";
import Tip from "../../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../../store/agent";
import type { EditorSelection } from "../../store/fold";
import { useNotebookStore } from "../../store/notebook";
import { useUiStore } from "../../store/ui";
import AgentMentionMenu from "../AgentMentionMenu.vue";
import AgentModelMenu from "../AgentModelMenu.vue";
import AgentModeMenu from "../AgentModeMenu.vue";
import AgentSlashMenu from "../AgentSlashMenu.vue";
import { composerTrigger } from "../rows";
import AgentQueue from "./AgentQueue.vue";
import { toAgentSelection, useActiveSelection } from "./useActiveSelection";
import { effortLabel, useAgentModels } from "./useAgentModels";
import type { SelectedMention } from "./useMentions";
import { useMentions } from "./useMentions";
import { usePromptHistory } from "./usePromptHistory";
import type { SlashAction } from "./useSlashCommands";
import { useSlashCommands } from "./useSlashCommands";

const props = defineProps<{
  cellMetaById: ReadonlyMap<CellId, CellDisplayMeta>;
  running: boolean;
  readOnly: boolean;
}>();
const emit = defineEmits<{
  /** A prompt is about to go out. */
  sending: [];
  /** /new or /clear was typed. */
  reset: [];
}>();

const roundButton =
  "ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-pill ui:border-0 ui:p-0 ui:block-6 ui:inline-6 ui:focus-on-fill ui:disabled:cursor-default ui:disabled:opacity-35";

const dispatcher = useDispatcher();
const agent = useAgentStore();
const store = useNotebookStore();
const ui = useUiStore();

const draft = ref("");
const input = ref<HTMLTextAreaElement | null>(null);
const modelMenu = ref<{ openMenu: () => void } | null>(null);

const models = useAgentModels();
const slash = useSlashCommands(draft, models);
const mentions = useMentions(draft, input, () => props.cellMetaById);
const history = usePromptHistory(draft, input, () => agent.state.turns.map((t) => t.prompt));
const { active: activeSelection, dismiss: dismissSelection } = useActiveSelection();

// destructured so the template unwraps them
const { chips, groups: mentionGroups, loadingVariables } = mentions;
const { activeIndex: mentionIndex } = mentions;
const { open: slashOpen, items: slashItems, activeIndex: slashIndex, emptyText } = slash;
const { models: providerModels, defaultLabel } = models;
const mentionOpen = computed(() => !slashOpen.value && mentions.open.value);

const hasProvider = computed(() => agent.availableProviders.length > 0);
const canSend = computed(() => !props.readOnly && hasProvider.value);

const provider = computed(() =>
  agent.availableProviders.find((p) => p.id === agent.selectedProvider),
);
/** The CLI has a shell whatever it is told, with nimbo's MCP or through it. */
const needsShell = computed(() => provider.value !== undefined && provider.value.confined !== true);
/** Three CLIs can have nimbo's MCP set up from here. */
const canConnect = computed(
  () =>
    provider.value?.transport === "cli" &&
    provider.value.mcpConfigured === false &&
    ["antigravity", "cursor", "opencode"].includes(agent.selectedProvider ?? ""),
);

const placeholder = computed(() => {
  if (props.running) return "Queue a follow-up";
  if (agent.selectedMode === "ask") return "Ask a question";
  if (agent.selectedMode === "plan") return "Describe what to plan";
  return "Build, fix or change something";
});

const selectionLabel = computed(() => {
  const cell = activeSelection.value?.selection.cell;
  return cell === undefined ? undefined : (props.cellMetaById.get(cell)?.label ?? cell);
});

const activeOptionId = computed(() => {
  if (slashOpen.value && slashItems.value[slashIndex.value] !== undefined)
    return `agent-slash-option-${String(slashIndex.value)}`;
  if (mentionOpen.value && mentions.items.value[mentionIndex.value] !== undefined)
    return `agent-mention-option-${String(mentionIndex.value)}`;
  return undefined;
});

function fitInput(): void {
  const el = input.value;
  if (el === null) return;
  if (draft.value === "") {
    el.style.blockSize = "";
    return;
  }
  el.style.blockSize = "auto";
  if (el.scrollHeight > 0) el.style.blockSize = `${String(el.scrollHeight)}px`;
}

function focusInput(): void {
  void nextTick(() => {
    input.value?.focus();
  });
}

function focusAtEnd(): void {
  void nextTick(() => {
    const el = input.value;
    if (el === null) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
}

/** A word that says what a command did, gone after three seconds or at the next key. */
const notice = ref<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function say(message: string): void {
  notice.value = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = null;
  }, 3000);
}

const modeWord = (mode: AgentMode): string =>
  mode === "plan" ? "Plan" : mode === "ask" ? "Ask" : "Agent";

const contextBanner = ref<string | null>(null);
function contextSummary(): string {
  const cells = plural(store.cellsInOrder.length, "cell");
  const errors = mentions.errorCells.value;
  const parts = [errors > 0 ? `${cells} (${plural(errors, "error")})` : cells];
  const sel = activeSelection.value;
  if (sel !== null)
    parts.push(`Selection: ${selectionLabel.value ?? ""} · ${formatSelectionRange(sel.selection)}`);
  if (mentions.selected.value.length > 0)
    parts.push(`Attached: ${mentions.selected.value.map((m) => `@${m.chipLabel}`).join(", ")}`);
  const access = { full: "Full Auto", workspace: "Workspace", notebook: "Notebook" };
  parts.push(`${modeWord(agent.selectedMode)}, ${access[agent.selectedAccess]}`);
  return parts.join(" · ");
}

/** The prompt that fixes the last failing cell; null when none fails. */
function fixPrompt(): string | null {
  const at = store.cellsInOrder.findLastIndex(
    (cell) => cell.status === "error" || store.lastExecutionOf(cell.id)?.error !== undefined,
  );
  const cell = store.cellsInOrder[at];
  if (cell === undefined) return null;
  const tag = `@${mentions.attachCell(cell, at)}`;
  const error = store.lastExecutionOf(cell.id)?.error;
  if (error === undefined) return `Fix the error in ${tag}.`;
  const text = error.message === "" ? error.name : `${error.name}: ${error.message}`;
  return text === "" ? `Fix the error in ${tag}.` : `Fix the error in ${tag}: ${text}`;
}

/** The prompt that explains the selected cell; null when none is selected. */
function explainPrompt(): string | null {
  const at = store.cellsInOrder.findIndex((cell) => cell.id === ui.selected);
  const cell = store.cellsInOrder[at];
  if (cell === undefined) return null;
  return `Explain what @${mentions.attachCell(cell, at)} does and how it fits into this notebook.`;
}

/** Runs a command of the / menu; it leaves the draft empty, or the prompt it wrote for the user to send. */
function runSlash(action: SlashAction): void {
  slash.rewind();
  let prompt: string | null = null;
  switch (action.kind) {
    case "mode":
      agent.setMode(action.mode);
      say(modeWord(action.mode));
      break;
    case "context":
      contextBanner.value = contextSummary();
      break;
    case "effort":
      agent.setEffort(action.level);
      say(`Effort set to ${effortLabel(action.level)}`);
      break;
    case "model":
      agent.selectedModel = action.modelId;
      say(`Model set to ${action.label}`);
      break;
    case "model-focus":
      draft.value = "";
      void nextTick(() => {
        modelMenu.value?.openMenu();
      });
      return;
    case "new":
      emit("reset");
      break;
    case "fix":
      prompt = fixPrompt();
      if (prompt === null) say("No failing cells in this notebook.");
      break;
    case "explain":
      prompt = explainPrompt();
      if (prompt === null) say("Select a cell first to explain it.");
      break;
    case "run":
      prompt = "Run all cells in this notebook and verify that everything succeeds without errors.";
      break;
  }
  draft.value = prompt ?? "";
  focusAtEnd();
}

function pickSlash(key: string): void {
  const item = slashItems.value.find((each) => each.key === key);
  if (item !== undefined) runSlash(item.action);
}

/** Runs a command typed out in full; answers the prompt and mode to send, or null when the command was all of it. */
function readDraft(): { readonly text: string; readonly mode: AgentMode } | null {
  const text = draft.value.trim();
  if (text === "") return null;
  if (/^\/(?:new|clear)$/iu.test(text)) {
    emit("reset");
    return null;
  }
  if (/^\/context$/iu.test(text)) {
    draft.value = "";
    contextBanner.value = contextSummary();
    return null;
  }
  const typed = /^\/(plan|ask)(?:\s+([\s\S]+))?$/iu.exec(text);
  if (typed === null) return { text, mode: agent.selectedMode };
  const mode: AgentMode = typed[1]?.toLowerCase() === "plan" ? "plan" : "ask";
  const rest = (typed[2] ?? "").trim();
  agent.setMode(mode);
  if (rest !== "") return { text: rest, mode };
  draft.value = "";
  say(modeWord(mode));
  return null;
}

type Payload = {
  readonly text: string;
  readonly options: {
    readonly mode: AgentMode;
    readonly selection?: AgentSelection;
    readonly mentions?: readonly SelectedMention["mention"][];
  };
  /** Puts back what was written, when it could not be sent. */
  readonly restore: () => void;
};

/** Takes the prompt and its context out of the composer. */
function takePayload(): Payload | null {
  const raw = draft.value;
  const read = readDraft();
  if (read === null) return null;
  const attached = mentions.selected.value;
  const pinned: EditorSelection | null = agent.pinnedSelection;
  const selection = toAgentSelection(activeSelection.value?.selection);

  draft.value = "";
  mentions.clear();
  history.leave();
  if (pinned !== null) agent.clearPinnedSelection();

  return {
    text: read.text,
    options: {
      mode: read.mode,
      ...(selection === undefined ? {} : { selection }),
      ...(attached.length === 0 ? {} : { mentions: attached.map((m) => m.mention) }),
    },
    restore: () => {
      // what was written since stays, after it
      draft.value = draft.value === "" ? raw : `${raw}\n\n${draft.value}`;
      mentions.selected.value = attached;
      if (pinned !== null) agent.pinSelection(pinned);
    },
  };
}

/** Sends the prompt; while a turn runs it waits in the queue, or stops that turn first with `now`. */
async function submit(now = false): Promise<void> {
  if (!canSend.value) return;
  const payload = takePayload();
  if (payload === null) return;
  const { text, options, restore } = payload;
  if (props.running && !now) {
    agent.enqueuePrompt({ text, ...options });
    return;
  }
  emit("sending");
  if (props.running) {
    if (!(await agent.sendNow({ text, ...options }))) restore();
    return;
  }
  if (!(await agent.send(text, options))) restore();
}

type Menu = {
  readonly count: number;
  readonly index: number;
  readonly move: (index: number) => void;
  /** False when there is nothing to pick. */
  readonly pick: () => boolean;
  readonly close: () => void;
};

function openMenu(): Menu | null {
  if (slashOpen.value) {
    return {
      count: slashItems.value.length,
      index: slashIndex.value,
      move: (index) => (slashIndex.value = index),
      pick: () => {
        const item = slashItems.value[slashIndex.value];
        if (item !== undefined) runSlash(item.action);
        return item !== undefined;
      },
      close: slash.dismiss,
    };
  }
  if (!mentionOpen.value) return null;
  return {
    count: mentions.items.value.length,
    index: mentionIndex.value,
    move: (index) => (mentionIndex.value = index),
    pick: () => {
      const item = mentions.items.value[mentionIndex.value];
      if (item !== undefined) mentions.pick(item);
      return item !== undefined;
    },
    close: mentions.dismiss,
  };
}

/** The open menu's own keys; true when it took the key. */
function menuTook(event: KeyboardEvent): boolean {
  const menu = openMenu();
  if (menu === null) return false;
  switch (event.key) {
    case "ArrowDown":
      if (menu.count > 0) menu.move((menu.index + 1) % menu.count);
      return true;
    case "ArrowUp":
      if (menu.count > 0) menu.move((menu.index - 1 + menu.count) % menu.count);
      return true;
    case "Enter":
    case "Tab":
      return !event.isComposing && menu.pick();
    case "Escape":
      menu.close();
      return true;
    default:
      return false;
  }
}

/** The composer's own keys; true when it took the key. */
function composerTook(event: KeyboardEvent): boolean {
  const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
  switch (event.key) {
    case "Tab":
      if (!event.shiftKey || event.isComposing) return false;
      say(modeWord(agent.cycleMode()));
      return true;
    case "ArrowUp":
      return plain && history.navigate(-1);
    case "ArrowDown":
      return plain && history.navigate(1);
    case "Enter": {
      if (event.isComposing) return false;
      const now = props.running && (event.metaKey || event.ctrlKey);
      if (event.shiftKey && !now) return false;
      void submit(now);
      return true;
    }
    default:
      return false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (menuTook(event) || composerTook(event)) event.preventDefault();
}

function onKeyup(event: KeyboardEvent): void {
  if (!["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) mentions.sync();
}

function onInput(): void {
  history.leave();
  mentions.sync();
}

watch(draft, (value) => {
  if (value !== "") notice.value = null;
  void nextTick(fitInput);
});
watch(() => agent.focusNonce, focusInput);
onMounted(() => {
  if (!props.readOnly) focusInput();
});
onBeforeUnmount(() => {
  clearTimeout(noticeTimer);
});

function selectProvider(id: AgentProviderId): void {
  agent.selectedProvider = id;
}

function selectModel(model: string | null): void {
  agent.selectedModel = model;
}

function connect(): void {
  if (agent.selectedProvider !== null) void agent.installMcp(agent.selectedProvider);
}

function jumpCell(cell: string | undefined): void {
  if (cell !== undefined) void dispatcher.dispatch("ui.select", { cell });
}

defineExpose({
  /** Empties the composer for a new conversation. */
  clear: () => {
    draft.value = "";
    contextBanner.value = null;
    mentions.clear();
  },
});
</script>

<template>
  <div
    v-if="!readOnly"
    data-part="agent-composer"
    class="ui:relative ui:flex ui:shrink-0 ui:flex-col ui:gap-1.5 ui:px-2 ui:pbe-2"
  >
    <AgentQueue @sending="emit('sending')" />

    <!-- Inline /context summary banner -->
    <div
      v-if="contextBanner !== null"
      data-part="agent-context-banner"
      role="status"
      class="ui:flex ui:items-start ui:gap-1.5 ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:px-2 ui:py-1.5 ui:text-tiny ui:text-fg-2"
    >
      <Layers
        class="ui:mt-0.5 ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
        aria-hidden="true"
      />
      <span class="ui:flex-1 ui:min-inline-0">{{ contextBanner }}</span>
      <button
        type="button"
        data-part="agent-context-banner-close"
        aria-label="Dismiss context summary"
        class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0.5 ui:text-muted ui:hover:text-fg"
        @click="contextBanner = null"
      >
        <X class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
      </button>
    </div>

    <p
      v-if="notice !== null"
      role="status"
      aria-live="polite"
      data-part="agent-slash-notice"
      class="ui:m-0 ui:px-1 ui:text-tiny ui:text-muted"
    >
      {{ notice }}
    </p>

    <div class="ui:relative">
      <AgentSlashMenu
        :open="slashOpen"
        :items="slashItems"
        :active-index="slashIndex"
        :empty-text="emptyText"
        @select="pickSlash"
        @hover="(index) => (slashIndex = index)"
      />
      <AgentMentionMenu
        :open="mentionOpen"
        :groups="mentionGroups"
        :active-index="mentionIndex"
        :loading-variables="loadingVariables"
        @select="mentions.pick"
        @hover="(index) => (mentionIndex = index)"
      />
      <div
        data-part="agent-composer-box"
        class="ui:flex ui:flex-col ui:gap-1 ui:rounded-card ui:border ui:border-border-2 ui:bg-sheet ui:p-1.5 ui:has-[textarea:focus-visible]:border-agent/60"
      >
        <div
          v-if="activeSelection !== null || chips.length > 0"
          data-part="agent-context-strip"
          class="ui:flex ui:flex-wrap ui:items-center ui:gap-1"
        >
          <SelectionPill
            v-if="activeSelection !== null"
            :selection="activeSelection.selection"
            :cell-label="selectionLabel"
            :pinned="activeSelection.pinned"
            clickable
            removable
            @select="jumpCell(activeSelection.selection.cell)"
            @remove="dismissSelection"
          />
          <ContextChip
            v-for="chip in chips"
            :key="chip.key"
            :kind="chip.kind"
            :label="chip.label"
            :detail="chip.detail"
            :cell-type="chip.cellType"
            :has-error="chip.hasError"
            :title="chip.title"
            :clickable="chip.cellId !== undefined"
            removable
            @select="jumpCell(chip.cellId)"
            @remove="mentions.remove(chip.key)"
          />
        </div>
        <textarea
          ref="input"
          v-model="draft"
          rows="2"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="slashOpen || mentionOpen"
          :aria-controls="
            slashOpen ? 'agent-slash-listbox' : mentionOpen ? 'agent-mention-listbox' : undefined
          "
          :aria-activedescendant="activeOptionId"
          data-part="agent-prompt-input"
          aria-label="Ask Nimbo agent"
          :placeholder="placeholder"
          class="ui:resize-none ui:overflow-y-auto ui:border-0 ui:bg-transparent ui:px-1.5 ui:py-1 ui:font-sans ui:text-ui ui:text-fg ui:max-block-36 ui:placeholder:text-muted ui:focus-visible:outline-transparent"
          @input="onInput"
          @click="mentions.sync"
          @keydown="onKeydown"
          @keyup="onKeyup"
        />
        <div class="ui:flex ui:items-center ui:gap-0.5 ui:min-inline-0">
          <template v-if="hasProvider">
            <AgentModeMenu
              :mode="agent.selectedMode"
              :access="agent.selectedAccess"
              :needs-shell="needsShell"
              :can-connect="canConnect"
              :connecting="agent.installingMcp"
              @update:mode="agent.setMode"
              @update:access="(access) => void agent.setAccess(access)"
              @connect="connect"
            />
            <AgentModelMenu
              ref="modelMenu"
              :providers="agent.availableProviders"
              :provider="agent.selectedProvider"
              :models="providerModels"
              :model="agent.selectedModel"
              :default-model-label="defaultLabel"
              :efforts="agent.availableEfforts"
              :effort="agent.selectedEffort"
              :format-effort="effortLabel"
              :disabled="running"
              @update:provider="selectProvider"
              @update:model="selectModel"
              @update:effort="agent.setEffort"
            />
          </template>
          <button
            v-else
            type="button"
            data-part="agent-configure"
            :class="composerTrigger"
            @click="dispatcher.dispatch('ui.settings.open', { query: 'agent' })"
          >
            <Settings class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
            Set up an agent
          </button>
          <span class="ui:ms-auto" />
          <Tip label="Add Context" side="top">
            <button
              type="button"
              data-part="agent-add-context"
              aria-label="Add context"
              :class="[composerTrigger, 'ui:shrink-0']"
              @click="mentions.insertTrigger"
            >
              <AtSign class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </button>
          </Tip>
          <Tip v-if="running && draft.trim() === ''" label="Stop" side="top">
            <button
              type="button"
              data-part="agent-stop"
              aria-label="Stop agent"
              :class="[roundButton, 'ui:bg-fg ui:text-sheet']"
              @click="agent.cancel()"
            >
              <Square class="ui:fill-current ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
            </button>
          </Tip>
          <Tip v-else :label="running ? 'Queue' : 'Send'" side="top">
            <button
              type="button"
              :data-part="running ? 'agent-queue-send' : 'agent-send'"
              :aria-label="running ? 'Queue follow-up' : 'Send message'"
              :disabled="draft.trim() === '' || !hasProvider"
              :class="[roundButton, 'ui:bg-agent ui:text-fill-fg']"
              @click="submit()"
            >
              <ArrowUp class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </button>
          </Tip>
        </div>
      </div>
    </div>
  </div>
</template>
