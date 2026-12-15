<!-- AgentView: full interactive chat side panel for driving the notebook live with local CLI or HTTP agents,
     showing rich markdown responses with clickable cell pills, live per-provider models, tool-call steps,
     error callouts with 1-click provider retry, turn checkpoints, inline @ mentions, and pending agent edits. -->
<script setup lang="ts">
import type { AgentMention, AgentProviderId, AgentTurn, Binding, Cell } from "@jsnb/core";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  KeyRound,
  LoaderCircle,
  Plug,
  RotateCcw,
  Settings,
  ShieldCheck,
  Square,
  SquarePen,
  Terminal,
  Undo2,
  X,
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import { plural } from "../app/models";
import { runsOff } from "../app/useShell";
import { linesOf, overOf, pendingEdit, whenOf, whoOf } from "../cells/agentEdit";
import { useCellNames } from "../cells/names";
import { useDispatcher } from "../commands/dispatch";
import { remPx } from "../composables/useResize";
import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import { useWorkspaceStore } from "../store/workspace";
import AgentMentionMenu from "./AgentMentionMenu.vue";
import AgentSlashMenu from "./AgentSlashMenu.vue";
import { loadAgentMarkdown, renderAgentFallback } from "./agentMarkdown";
import ProviderIcon from "./ProviderIcon.vue";
import ViewHead from "./ViewHead.vue";
import { rowAction, rowButton, wordButton } from "./rows";

type MentionCandidate = {
  readonly key: string;
  readonly kind: AgentMention["kind"];
  readonly label: string;
  readonly detail: string;
  readonly chipLabel: string;
  readonly mention: AgentMention;
  readonly searchText: string;
};

type SelectedMention = {
  readonly key: string;
  readonly chipLabel: string;
  readonly detail: string;
  readonly mention: AgentMention;
};

type MentionToken = {
  readonly start: number;
  readonly end: number;
  readonly query: string;
};

type SlashCommandIcon = "effort" | "model" | "fix" | "explain" | "run" | "new";

type SlashCommandAction =
  | { readonly kind: "effort"; readonly level: string }
  | { readonly kind: "model-focus" }
  | { readonly kind: "model"; readonly modelId: string | null; readonly label: string }
  | { readonly kind: "fix" }
  | { readonly kind: "explain" }
  | { readonly kind: "run" }
  | { readonly kind: "new" };

type SlashCommandCandidate = {
  readonly key: string;
  readonly command: string;
  readonly description: string;
  readonly icon: SlashCommandIcon;
  readonly badge?: string;
  readonly active?: boolean;
  readonly searchText: string;
  readonly action: SlashCommandAction;
};

const MENTION_TRIGGER_RE = /(?:^|\s)@([^\s@]*)$/u;
const LIVE_EXPANDED_MAX_STEPS = 3;

const dispatcher = useDispatcher();
const agent = useAgentStore();
const store = useNotebookStore();
const workspace = useWorkspaceStore();
const settings = useSettingsStore();
const ui = useUiStore();
const names = useCellNames();

const draft = ref("");
const input = ref<HTMLTextAreaElement | null>(null);
const modelSelect = ref<HTMLSelectElement | null>(null);
const timeline = ref<HTMLElement | null>(null);
const renderMarkdown = shallowRef<((source: string) => string) | null>(null);

const selectedMentions = ref<readonly SelectedMention[]>([]);
const mentionToken = ref<MentionToken | null>(null);
const mentionDismissedAt = ref<number | null>(null);
const activeMentionIndex = ref(0);
const slashDismissedFor = ref<string | null>(null);
const activeSlashIndex = ref(0);
const slashNotice = ref<string | null>(null);
let slashNoticeTimer: ReturnType<typeof setTimeout> | null = null;
const liveBindings = shallowRef<readonly Binding[]>([]);
const loadingVariables = ref(false);

const pendingTurnAction = ref<string | null>(null);
const acceptedTurns = ref<ReadonlySet<string>>(new Set());
const expandedTurns = ref<ReadonlySet<string>>(new Set());
const runningStepsOverride = ref<ReadonlyMap<string, boolean>>(new Map());
const stickToBottom = ref(true);

void loadAgentMarkdown().then((loaded) => {
  renderMarkdown.value = loaded;
});

const turns = computed(() => agent.state.turns);
const running = computed(() => agent.state.running || agent.sending);
const hasProvider = computed(() => agent.availableProviders.length > 0);
const readOnly = computed(() => runsOff(store));
const configuredModel = computed(() => {
  const m = settings.valueOf("agent.model");
  return typeof m === "string" && m.trim() !== "" ? m.trim() : null;
});
const providerModels = computed(() =>
  agent.selectedProvider === null ? [] : (agent.modelsByProvider[agent.selectedProvider] ?? []),
);
const defaultModelLabel = computed(() => {
  if (configuredModel.value !== null) return `Default (${configuredModel.value})`;
  if (agent.loadingModels && providerModels.value.length === 0) return "Default (loading…)";
  return "Default";
});
const selectedProviderInfo = computed(
  () => agent.availableProviders.find((p) => p.id === agent.selectedProvider) ?? null,
);
const isCliFallback = computed(
  () =>
    selectedProviderInfo.value?.transport === "cli" &&
    selectedProviderInfo.value.mcpConfigured === false,
);
const mcpConnected = computed(() => selectedProviderInfo.value?.mcpConfigured === true);
const canAutoInstallMcp = computed(() => {
  if (!isCliFallback.value) return false;
  const id = selectedProviderInfo.value?.id;
  return id === "antigravity" || id === "cursor" || id === "opencode";
});
const scopeLabel = computed(() => {
  if (agent.selectedScope === "workspace") return "Workspace";
  if (isCliFallback.value) return "CLI mode";
  return mcpConnected.value ? "Notebook · MCP" : "Notebook";
});
const scopeTip = computed(() => {
  if (agent.selectedScope === "workspace") {
    return "Workspace scope: allow broader workspace edits and shell commands";
  }
  if (isCliFallback.value) {
    return "Running via Nimbo CLI (shell access); connect MCP for notebook-only sandboxing";
  }
  return mcpConnected.value
    ? "Notebook-scoped via Nimbo MCP: focus on this notebook and its dependencies"
    : "Notebook-scoped: focus on this notebook and its dependencies";
});

const slashQuery = computed<string | null>(() => {
  if (running.value) return null;
  const value = draft.value;
  if (!value.startsWith("/") || value.includes("\n")) return null;
  const body = value.slice(1);
  const spaceAt = body.indexOf(" ");
  if (spaceAt !== -1) {
    const head = body.slice(0, spaceAt).toLowerCase();
    if (head !== "effort" && head !== "model") return null;
  }
  return body;
});

const slashOpen = computed(
  () => slashQuery.value !== null && slashDismissedFor.value !== draft.value,
);

const mentionOpen = computed(
  () =>
    !slashOpen.value &&
    mentionToken.value !== null &&
    !running.value &&
    mentionDismissedAt.value !== mentionToken.value.start,
);

const activePopupOptionId = computed<string | undefined>(() => {
  if (slashOpen.value && filteredSlashCommands.value[activeSlashIndex.value] !== undefined) {
    return `agent-slash-option-${String(activeSlashIndex.value)}`;
  }
  if (mentionOpen.value && filteredMentions.value[activeMentionIndex.value] !== undefined) {
    return `agent-mention-option-${String(activeMentionIndex.value)}`;
  }
  return undefined;
});

function formatEffortLabel(level: string): string {
  if (level === "") return "";
  if (level.toLowerCase() === "xhigh") return "XHigh";
  return `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;
}

const currentModelBadge = computed(() => {
  if (agent.selectedModel === null) return "Default";
  return (
    providerModels.value.find((m) => m.id === agent.selectedModel)?.label ?? agent.selectedModel
  );
});

const filteredSlashCommands = computed<readonly SlashCommandCandidate[]>(() => {
  const query = slashQuery.value;
  if (query === null) return [];

  const spaceAt = query.indexOf(" ");
  if (spaceAt !== -1 && query.slice(0, spaceAt).toLowerCase() === "model") {
    const needle = query
      .slice(spaceAt + 1)
      .trim()
      .toLowerCase();
    const modelItems: SlashCommandCandidate[] = [
      {
        key: "model:default",
        command: "/model default",
        description: defaultModelLabel.value,
        icon: "model",
        badge: agent.selectedModel === null ? "active" : undefined,
        active: agent.selectedModel === null,
        searchText: `default ${defaultModelLabel.value}`.toLowerCase(),
        action: { kind: "model", modelId: null, label: defaultModelLabel.value },
      },
      ...providerModels.value.map((m) => ({
        key: `model:${m.id}`,
        command: `/model ${m.id}`,
        description: m.label,
        icon: "model" as const,
        badge: agent.selectedModel === m.id ? "active" : undefined,
        active: agent.selectedModel === m.id,
        searchText: `${m.id} ${m.label}`.toLowerCase(),
        action: { kind: "model" as const, modelId: m.id, label: m.label },
      })),
    ];
    return needle === ""
      ? modelItems
      : modelItems.filter((item) => item.searchText.includes(needle));
  }

  const baseItems: SlashCommandCandidate[] = [];
  for (const level of agent.availableEfforts) {
    const label = formatEffortLabel(level);
    const active = agent.selectedEffort === level;
    baseItems.push({
      key: `effort:${level}`,
      command: `/effort ${level}`,
      description: `Set reasoning effort to ${label}`,
      icon: "effort",
      badge: active ? "active" : undefined,
      active,
      searchText: `effort ${level} ${label}`.toLowerCase(),
      action: { kind: "effort", level },
    });
  }
  baseItems.push(
    {
      key: "model",
      command: "/model",
      description: "Switch agent model",
      icon: "model",
      badge: currentModelBadge.value,
      searchText: "model switch provider",
      action: { kind: "model-focus" },
    },
    {
      key: "fix",
      command: "/fix",
      description: "Fix the last failing cell",
      icon: "fix",
      searchText: "fix error debug failing cell",
      action: { kind: "fix" },
    },
    {
      key: "explain",
      command: "/explain",
      description: "Explain the selected cell",
      icon: "explain",
      searchText: "explain selected cell",
      action: { kind: "explain" },
    },
    {
      key: "run",
      command: "/run",
      description: "Run and verify all cells",
      icon: "run",
      searchText: "run verify notebook cells",
      action: { kind: "run" },
    },
    {
      key: "new",
      command: "/new",
      description: "Start a new conversation",
      icon: "new",
      searchText: "new reset clear conversation",
      action: { kind: "new" },
    },
  );

  const needle = query.trim().replace(/\s+/gu, " ").toLowerCase();
  if (needle === "") return baseItems;
  return baseItems.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(needle) || item.searchText.includes(needle),
  );
});

const slashEmptyText = computed(() => {
  const q = slashQuery.value?.trim().toLowerCase() ?? "";
  if ((q === "effort" || q.startsWith("effort ")) && agent.availableEfforts.length === 0) {
    return "Current model does not support effort levels.";
  }
  return "No matching commands.";
});

function firstLineOf(source: string): string {
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
  }
  return "";
}

const allMentionCandidates = computed<readonly MentionCandidate[]>(() => {
  const items: MentionCandidate[] = [];

  for (let i = 0; i < store.cellsInOrder.length; i += 1) {
    const cell = store.cellsInOrder[i];
    if (cell === undefined) continue;
    const num = String(i + 1);
    const chipLabel = `cell-${num}`;
    const cellName = names.value.get(cell.id) ?? "";
    const detail = cellName !== "" ? cellName : firstLineOf(cell.source) || cell.type;
    items.push({
      key: `cell:${cell.id}`,
      kind: "cell",
      label: `@${chipLabel}`,
      detail,
      chipLabel,
      mention: { kind: "cell", cell: cell.id },
      searchText: `${chipLabel} cell ${num} ${cell.id} ${detail}`.toLowerCase(),
    });
  }

  const seenVars = new Set<string>();
  for (const binding of liveBindings.value) {
    if (seenVars.has(binding.name)) continue;
    seenVars.add(binding.name);
    items.push({
      key: `variable:${binding.name}`,
      kind: "variable",
      label: `@${binding.name}`,
      detail: binding.preview,
      chipLabel: binding.name,
      mention: { kind: "variable", name: binding.name },
      searchText: `${binding.name} var variable ${binding.preview}`.toLowerCase(),
    });
  }
  for (const entry of store.mirror.graph.values()) {
    for (const name of entry.defines) {
      if (seenVars.has(name)) continue;
      seenVars.add(name);
      items.push({
        key: `variable:${name}`,
        kind: "variable",
        label: `@${name}`,
        detail: "defined in notebook",
        chipLabel: name,
        mention: { kind: "variable", name },
        searchText: `${name} var variable`.toLowerCase(),
      });
    }
  }

  const currentPath = store.mirror.notebook?.path;
  for (const nb of workspace.info?.notebooks ?? []) {
    items.push({
      key: `file:${nb.path}`,
      kind: "file",
      label: `@${nb.path}`,
      detail: nb.path === currentPath ? "current notebook" : "notebook",
      chipLabel: nb.path,
      mention: { kind: "file", path: nb.path },
      searchText: `${nb.path} file notebook`.toLowerCase(),
    });
  }

  return items;
});

const filteredMentions = computed<readonly MentionCandidate[]>(() => {
  const token = mentionToken.value;
  if (token === null) return [];
  const needle = token.query.trim().toLowerCase();
  const matches =
    needle === ""
      ? allMentionCandidates.value
      : allMentionCandidates.value.filter((item) => item.searchText.includes(needle));
  return matches.slice(0, 20);
});

let scopeRequestId = 0;
async function refreshMentionVariables(): Promise<void> {
  if (store.mirror.notebook === null) return;
  if (store.connection !== "live" && store.connection !== "viewOnly") return;
  const paused = store.mirror.notebook.kernel.state === "paused";
  const hasClient = store.cellsInOrder.some((c) => c.type === "client");
  scopeRequestId += 1;
  const mine = scopeRequestId;
  loadingVariables.value = true;
  try {
    const reads: Promise<
      { readonly bindings: readonly Binding[] } | { readonly failed: string }
    >[] = [];
    if (!paused) reads.push(store.scope("server"));
    if (hasClient) reads.push(store.scope("client"));
    const results = await Promise.all(reads);
    if (mine !== scopeRequestId) return;
    const collected: Binding[] = [];
    const seen = new Set<string>();
    for (const res of results) {
      if (!("bindings" in res)) continue;
      for (const b of res.bindings) {
        if (seen.has(b.name)) continue;
        seen.add(b.name);
        collected.push(b);
      }
    }
    liveBindings.value = collected;
  } finally {
    if (mine === scopeRequestId) loadingVariables.value = false;
  }
}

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

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 3 * remPx();
}

function onTimelineScroll(): void {
  const el = timeline.value;
  if (el !== null) stickToBottom.value = isNearBottom(el);
}

function scrollToBottom(force = false): void {
  const current = timeline.value;
  if (!force && (!stickToBottom.value || (current !== null && !isNearBottom(current)))) return;
  if (force) stickToBottom.value = true;
  void nextTick(() => {
    const el = timeline.value;
    if (el !== null) el.scrollTop = el.scrollHeight;
  });
}

function turnHtml(text: string): string {
  return renderMarkdown.value !== null ? renderMarkdown.value(text) : renderAgentFallback(text);
}

function onResponseClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const pill = target.closest("[data-jump-cell]");
  if (!(pill instanceof HTMLElement)) return;
  const id = pill.dataset.jumpCell;
  if (id !== undefined && id !== "") jumpCell(id);
}

function otherProviders(provider: AgentProviderId) {
  return agent.availableProviders.filter((p) => p.id !== provider);
}

function retryWithProvider(turn: AgentTurn, provider: AgentProviderId): void {
  if (running.value) return;
  agent.selectedProvider = provider;
  agent.selectedModel = null;
  scrollToBottom(true);
  void agent.send(turn.prompt, {
    ...(turn.cell === undefined ? {} : { cell: turn.cell }),
    provider,
    model: null,
    effort: null,
  });
}

function isStepsExpanded(turn: AgentTurn): boolean {
  if (turn.status === "running") {
    const manual = runningStepsOverride.value.get(turn.id);
    if (manual !== undefined) return manual;
    return turn.steps.length <= LIVE_EXPANDED_MAX_STEPS;
  }
  return expandedTurns.value.has(turn.id);
}

function toggleTurnSteps(turn: AgentTurn): void {
  if (turn.status === "running") {
    const next = new Map(runningStepsOverride.value);
    next.set(turn.id, !isStepsExpanded(turn));
    runningStepsOverride.value = next;
    return;
  }
  const next = new Set(expandedTurns.value);
  if (next.has(turn.id)) next.delete(turn.id);
  else next.add(turn.id);
  expandedTurns.value = next;
}

function lastStepSummary(turn: AgentTurn): string {
  return turn.steps.at(-1)?.summary ?? "";
}

function turnHasStepError(turn: AgentTurn): boolean {
  return turn.steps.some((step) => step.status === "error");
}

function showSlashNotice(message: string): void {
  slashNotice.value = message;
  if (slashNoticeTimer !== null) clearTimeout(slashNoticeTimer);
  slashNoticeTimer = setTimeout(() => {
    slashNotice.value = null;
    slashNoticeTimer = null;
  }, 3000);
}

function focusComposerAtEnd(): void {
  void nextTick(() => {
    const el = input.value;
    if (el !== null) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  });
}

function attachCellMention(cell: Cell, index: number): string {
  const chipLabel = `cell-${String(index + 1)}`;
  const key = `cell:${cell.id}`;
  const cellName = names.value.get(cell.id) ?? "";
  const detail = cellName !== "" ? cellName : firstLineOf(cell.source) || cell.type;
  if (!selectedMentions.value.some((m) => m.key === key)) {
    selectedMentions.value = [
      ...selectedMentions.value,
      {
        key,
        chipLabel,
        detail,
        mention: { kind: "cell", cell: cell.id },
      },
    ];
  }
  return chipLabel;
}

function executeSlashCommand(item: SlashCommandCandidate): void {
  slashDismissedFor.value = null;
  activeSlashIndex.value = 0;

  const { action: cmd } = item;
  if (cmd.kind === "effort") {
    agent.setEffort(cmd.level);
    draft.value = "";
    showSlashNotice(`Effort set to ${formatEffortLabel(cmd.level)}`);
    focusComposerAtEnd();
    return;
  }
  if (cmd.kind === "model-focus") {
    draft.value = "";
    void nextTick(() => {
      modelSelect.value?.focus();
    });
    return;
  }
  if (cmd.kind === "model") {
    agent.selectedModel = cmd.modelId;
    draft.value = "";
    showSlashNotice(`Model set to ${cmd.label}`);
    focusComposerAtEnd();
    return;
  }
  if (cmd.kind === "new") {
    draft.value = "";
    selectedMentions.value = [];
    mentionToken.value = null;
    mentionDismissedAt.value = null;
    void agent.reset();
    focusComposerAtEnd();
    return;
  }
  if (cmd.kind === "fix") {
    let failingIndex = -1;
    for (let i = store.cellsInOrder.length - 1; i >= 0; i -= 1) {
      const cell = store.cellsInOrder[i];
      if (cell === undefined) continue;
      if (cell.status === "error" || store.lastExecutionOf(cell.id)?.error !== undefined) {
        failingIndex = i;
        break;
      }
    }
    if (failingIndex === -1) {
      draft.value = "";
      showSlashNotice("No failing cells in this notebook.");
      focusComposerAtEnd();
      return;
    }
    const failingCell = store.cellsInOrder[failingIndex];
    if (failingCell === undefined) return;
    const chipLabel = attachCellMention(failingCell, failingIndex);
    const error = store.lastExecutionOf(failingCell.id)?.error;
    const errorText =
      error === undefined
        ? ""
        : error.message !== ""
          ? `${error.name}: ${error.message}`
          : error.name;
    draft.value =
      errorText !== ""
        ? `Fix the error in @${chipLabel}: ${errorText}`
        : `Fix the error in @${chipLabel}.`;
    focusComposerAtEnd();
    return;
  }
  if (cmd.kind === "explain") {
    const selectedId = ui.selected;
    const selectedIndex =
      selectedId === null ? -1 : store.cellsInOrder.findIndex((cell) => cell.id === selectedId);
    const selectedCell = selectedIndex >= 0 ? store.cellsInOrder[selectedIndex] : undefined;
    if (selectedCell === undefined) {
      draft.value = "";
      showSlashNotice("Select a cell first to explain it.");
      focusComposerAtEnd();
      return;
    }
    const chipLabel = attachCellMention(selectedCell, selectedIndex);
    draft.value = `Explain what @${chipLabel} does and how it fits into this notebook.`;
    focusComposerAtEnd();
    return;
  }
  draft.value =
    "Run all cells in this notebook and verify that everything succeeds without errors.";
  focusComposerAtEnd();
}

function selectSlashCommandByKey(key: string): void {
  const item = filteredSlashCommands.value.find((candidate) => candidate.key === key);
  if (item !== undefined) executeSlashCommand(item);
}

function isTurnAccepted(turn: AgentTurn): boolean {
  if (acceptedTurns.value.has(turn.id)) return true;
  const changed = turn.changedCells;
  if (changed === undefined || changed.length === 0) return false;
  return !changed.some((id) => {
    const edit = store.byId.get(id)?.meta.lastEdit;
    return edit !== undefined && edit.by !== "external" && edit.review !== undefined;
  });
}

async function onAcceptTurn(runId: string): Promise<void> {
  if (pendingTurnAction.value !== null) return;
  pendingTurnAction.value = runId;
  try {
    const ok = await agent.acceptTurn(runId);
    if (ok) acceptedTurns.value = new Set([...acceptedTurns.value, runId]);
  } finally {
    pendingTurnAction.value = null;
  }
}

async function onRevertTurn(runId: string): Promise<void> {
  if (pendingTurnAction.value !== null) return;
  pendingTurnAction.value = runId;
  try {
    await agent.revertTurn(runId);
  } finally {
    pendingTurnAction.value = null;
  }
}

function syncMentionToken(): void {
  const el = input.value;
  if (el === null) {
    mentionToken.value = null;
    return;
  }
  const cursor = el.selectionStart;
  const before = draft.value.slice(0, cursor);
  const match = MENTION_TRIGGER_RE.exec(before);
  if (match === null) {
    mentionToken.value = null;
    mentionDismissedAt.value = null;
    return;
  }
  const query = match[1] ?? "";
  const atIndex = cursor - query.length - 1;
  if (mentionDismissedAt.value !== null && mentionDismissedAt.value !== atIndex) {
    mentionDismissedAt.value = null;
  }
  mentionToken.value = { start: atIndex, end: cursor, query };
  activeMentionIndex.value = 0;
}

function selectMention(item: MentionCandidate): void {
  const token = mentionToken.value;
  if (token !== null) {
    const before = draft.value.slice(0, token.start);
    const after = draft.value.slice(token.end);
    const needsSpace = after === "" || !/^\s/u.test(after);
    const inserted = needsSpace ? `${item.label} ` : item.label;
    draft.value = `${before}${inserted}${after}`;
    const caret = before.length + item.label.length + 1;
    void nextTick(() => {
      const el = input.value;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(caret, caret);
      }
    });
  }
  if (!selectedMentions.value.some((m) => m.key === item.key)) {
    selectedMentions.value = [
      ...selectedMentions.value,
      {
        key: item.key,
        chipLabel: item.chipLabel,
        detail: item.detail,
        mention: item.mention,
      },
    ];
  }
  mentionToken.value = null;
  mentionDismissedAt.value = null;
}

function removeMention(key: string): void {
  selectedMentions.value = selectedMentions.value.filter((m) => m.key !== key);
}

function closeMentionMenu(): void {
  if (mentionToken.value !== null) mentionDismissedAt.value = mentionToken.value.start;
}

onMounted(() => {
  if (!readOnly.value) {
    void nextTick(() => {
      input.value?.focus();
    });
  }
  scrollToBottom(true);
});

onBeforeUnmount(() => {
  if (slashNoticeTimer !== null) {
    clearTimeout(slashNoticeTimer);
    slashNoticeTimer = null;
  }
});

watch(draft, (value) => {
  if (slashDismissedFor.value !== null && slashDismissedFor.value !== value) {
    slashDismissedFor.value = null;
  }
  if (value !== "" && slashNotice.value !== null) {
    slashNotice.value = null;
  }
});

watch(filteredSlashCommands, (items) => {
  if (activeSlashIndex.value >= items.length) activeSlashIndex.value = 0;
});

watch(
  () => agent.selectedProvider,
  (provider) => {
    if (provider !== null) void agent.loadModels(provider);
  },
  { immediate: true },
);

watch(mentionOpen, (isOpen, wasOpen) => {
  if (isOpen && !wasOpen) void refreshMentionVariables();
});

watch(filteredMentions, (items) => {
  if (activeMentionIndex.value >= items.length) activeMentionIndex.value = 0;
});

watch(
  () => agent.focusNonce,
  () => {
    void nextTick(() => {
      input.value?.focus();
    });
  },
);

watch(
  () => {
    const last = turns.value.at(-1);
    return `${String(turns.value.length)}:${String(last?.steps.length ?? 0)}:${String(last?.text.length ?? 0)}:${last?.status ?? ""}`;
  },
  () => {
    scrollToBottom();
  },
);

async function submit(): Promise<void> {
  const text = draft.value.trim();
  if (text === "" || running.value || readOnly.value || !hasProvider.value) return;
  const chips = selectedMentions.value;
  draft.value = "";
  selectedMentions.value = [];
  mentionToken.value = null;
  mentionDismissedAt.value = null;
  scrollToBottom(true);
  const ok = await agent.send(text, {
    ...(chips.length > 0 ? { mentions: chips.map((c) => c.mention) } : {}),
  });
  if (!ok) {
    draft.value = text;
    selectedMentions.value = chips;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (slashOpen.value) {
    const count = filteredSlashCommands.value.length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (count > 0) activeSlashIndex.value = (activeSlashIndex.value + 1) % count;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (count > 0) activeSlashIndex.value = (activeSlashIndex.value - 1 + count) % count;
      return;
    }
    if ((event.key === "Enter" || event.key === "Tab") && !event.isComposing) {
      const picked = filteredSlashCommands.value[activeSlashIndex.value];
      if (picked !== undefined) {
        event.preventDefault();
        executeSlashCommand(picked);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      slashDismissedFor.value = draft.value;
      return;
    }
  }

  if (mentionOpen.value) {
    const count = filteredMentions.value.length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (count > 0) activeMentionIndex.value = (activeMentionIndex.value + 1) % count;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (count > 0) activeMentionIndex.value = (activeMentionIndex.value - 1 + count) % count;
      return;
    }
    if ((event.key === "Enter" || event.key === "Tab") && !event.isComposing) {
      const picked = filteredMentions.value[activeMentionIndex.value];
      if (picked !== undefined) {
        event.preventDefault();
        selectMention(picked);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMentionMenu();
      return;
    }
  }

  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void submit();
  }
}

function onKeyup(event: KeyboardEvent): void {
  if (
    event.key === "ArrowUp" ||
    event.key === "ArrowDown" ||
    event.key === "Enter" ||
    event.key === "Escape"
  ) {
    return;
  }
  syncMentionToken();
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

function onModelChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const value = target.value.trim();
  agent.selectedModel = value === "" ? null : value;
}

function onEffortChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const value = target.value.trim();
  agent.setEffort(value === "" ? null : value);
}

function toggleScope(): void {
  agent.selectedScope = agent.selectedScope === "notebook" ? "workspace" : "notebook";
}

function onInstallMcp(): void {
  const provider = agent.selectedProvider;
  if (provider !== null) void agent.installMcp(provider);
}

function openSettings(): void {
  void dispatcher.dispatch("ui.settings.open", { query: "agent" });
}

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
  <!-- eslint-disable vue/no-v-html -- agent replies are sanitized by DOMPurify (editor/render.ts) via agentMarkdown.ts -->
  <ViewHead id="side-title" title="Agent" region="side">
    <span class="ui:ms-auto ui:flex ui:items-center ui:gap-0.5">
      <Tip v-if="turns.length > 0 && !running" label="New conversation" side="bottom">
        <button
          type="button"
          data-part="agent-reset"
          aria-label="New conversation"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-6 ui:inline-6 ui:hover:bg-well ui:hover:text-fg"
          @click="agent.reset()"
        >
          <SquarePen class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
      <Tip label="Agent settings" side="bottom">
        <button
          type="button"
          data-part="agent-settings"
          aria-label="Agent settings"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-6 ui:inline-6 ui:hover:bg-well ui:hover:text-fg"
          @click="openSettings"
        >
          <Settings class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        </button>
      </Tip>
    </span>
  </ViewHead>

  <div class="ui:flex ui:flex-1 ui:flex-col ui:overflow-hidden ui:min-block-0 ui:min-inline-0">
    <!-- Scrollable chat timeline + pending edits -->
    <div
      ref="timeline"
      data-part="agent-timeline"
      class="ui:flex ui:flex-1 ui:flex-col ui:gap-2.5 ui:overflow-y-auto ui:px-2.5 ui:py-2.5 ui:min-block-0 ui:min-inline-0"
      @scroll="onTimelineScroll"
    >
      <div v-if="turns.length > 0" class="ui:flex ui:flex-col ui:gap-2.5 ui:min-inline-0">
        <article
          v-for="turn in turns"
          :key="turn.id"
          data-part="agent-turn"
          :data-status="turn.status"
          class="ui:flex ui:flex-col ui:gap-1.5 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-2 ui:min-inline-0"
        >
          <div class="ui:flex ui:flex-col ui:gap-1 ui:min-inline-0">
            <p
              data-part="agent-turn-prompt"
              class="ui:m-0 ui:text-tiny ui:font-medium ui:wrap-anywhere ui:whitespace-pre-wrap ui:text-fg ui:min-inline-0"
            >
              {{ turn.prompt }}
            </p>
            <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:min-inline-0">
              <span
                data-part="agent-turn-provider"
                class="ui:inline-flex ui:items-center ui:gap-1 ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
              >
                <ProviderIcon
                  :provider="turn.provider"
                  class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3"
                />
                <span>{{ turn.provider }}</span>
              </span>
              <span
                v-if="turn.model !== undefined && turn.model !== ''"
                class="ui:max-w-36 ui:truncate ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
                >{{ turn.model }}</span
              >
              <span
                v-if="turn.effort !== undefined && turn.effort !== ''"
                data-part="agent-turn-effort"
                class="ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-muted"
                >{{ formatEffortLabel(turn.effort) }}</span
              >
            </div>
          </div>

          <div v-if="turn.steps.length > 0" class="ui:flex ui:flex-col ui:gap-1 ui:min-inline-0">
            <button
              type="button"
              data-part="agent-steps-toggle"
              :aria-expanded="isStepsExpanded(turn)"
              class="ui:inline-flex ui:w-fit ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-transparent ui:px-1 ui:py-0.5 ui:text-tiny ui:text-muted ui:max-inline-full ui:min-inline-0 ui:hover:bg-well ui:hover:text-fg"
              @click="toggleTurnSteps(turn)"
            >
              <ChevronDown
                v-if="isStepsExpanded(turn)"
                class="ui:shrink-0 ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <ChevronRight v-else class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
              <LoaderCircle
                v-if="turn.status === 'running'"
                class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3 ui:motion-safe:animate-spin"
                aria-hidden="true"
              />
              <X
                v-else-if="turnHasStepError(turn)"
                class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <Check
                v-else
                class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <span class="ui:shrink-0">{{ plural(turn.steps.length, "step") }}</span>
              <span
                v-if="
                  turn.status === 'running' &&
                  !isStepsExpanded(turn) &&
                  lastStepSummary(turn) !== ''
                "
                data-part="agent-steps-latest"
                class="ui:truncate ui:text-muted ui:min-inline-0"
              >
                · {{ lastStepSummary(turn) }}
              </span>
            </button>

            <ul
              v-if="isStepsExpanded(turn)"
              data-part="agent-steps-list"
              class="ui:m-0 ui:ms-1 ui:flex ui:list-none ui:flex-col ui:gap-0.5 ui:border-s ui:border-border ui:p-0 ui:ps-2 ui:min-inline-0"
            >
              <li
                v-for="step in turn.steps"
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
                    <X
                      v-else
                      class="ui:shrink-0 ui:text-err ui:block-3 ui:inline-3"
                      aria-hidden="true"
                    />
                    <button
                      v-if="step.cell !== undefined"
                      type="button"
                      class="ui:cursor-pointer ui:truncate ui:border-0 ui:bg-transparent ui:p-0 ui:text-start ui:text-tiny ui:text-fg-2 ui:hover:text-fg ui:hover:underline"
                      @click="jumpCell(step.cell)"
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
            v-if="turn.text !== ''"
            data-part="agent-response"
            class="ui:prose ui:text-tiny ui:max-inline-full ui:min-inline-0"
            @click="onResponseClick"
            v-html="turnHtml(turn.text)"
          />

          <div
            v-if="turn.error !== undefined"
            data-part="agent-error"
            class="ui:flex ui:flex-col ui:gap-1.5 ui:rounded-control ui:border ui:border-err/40 ui:bg-err/10 ui:px-2 ui:py-1.5 ui:text-tiny ui:text-err ui:min-inline-0"
          >
            <p class="ui:m-0 ui:wrap-anywhere ui:whitespace-pre-wrap ui:min-inline-0">
              {{ turn.error }}
            </p>
            <div
              v-if="!running && !readOnly && otherProviders(turn.provider).length > 0"
              class="ui:flex ui:flex-wrap ui:gap-1"
            >
              <button
                v-for="other in otherProviders(turn.provider)"
                :key="other.id"
                type="button"
                data-part="agent-retry-provider"
                :data-provider="other.id"
                class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-err/40 ui:bg-ground ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg ui:hover:border-agent/60 ui:hover:text-agent"
                @click="retryWithProvider(turn, other.id)"
              >
                <RotateCcw class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
                Retry with {{ other.name }}
              </button>
            </div>
          </div>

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

          <div v-if="turn.reverted === true" class="ui:flex ui:items-center ui:gap-1.5 ui:pt-0.5">
            <span
              data-part="agent-turn-reverted"
              class="ui:inline-flex ui:items-center ui:rounded-control ui:bg-well ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-muted"
            >
              Reverted
            </span>
          </div>

          <div
            v-else-if="
              !readOnly &&
              turn.status !== 'running' &&
              turn.changedCells !== undefined &&
              turn.changedCells.length > 0
            "
            class="ui:flex ui:flex-wrap ui:items-center ui:gap-1.5 ui:pt-0.5"
          >
            <button
              type="button"
              data-part="agent-accept-turn"
              :disabled="running || pendingTurnAction === turn.id || isTurnAccepted(turn)"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-ok/40 ui:bg-ok-soft ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-ok-text ui:hover:border-ok ui:disabled:cursor-default ui:disabled:opacity-50"
              @click="onAcceptTurn(turn.id)"
            >
              <Check class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
              {{ isTurnAccepted(turn) ? "Accepted" : "Accept all" }}
            </button>
            <button
              type="button"
              data-part="agent-revert-turn"
              :disabled="running || pendingTurnAction === turn.id"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-sheet ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-err/50 ui:hover:text-err ui:disabled:cursor-default ui:disabled:opacity-50"
              @click="onRevertTurn(turn.id)"
            >
              <Undo2 class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
              Undo turn
            </button>
          </div>

          <div
            v-if="turn.status === 'running'"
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
            <span>{{ turn.steps.length === 0 && turn.text === "" ? "Thinking" : "Working" }}</span>
          </div>
        </article>
      </div>

      <div
        v-else
        class="ui:flex ui:flex-1 ui:flex-col ui:items-start ui:justify-center ui:gap-2 ui:px-1 ui:py-4 ui:text-tiny ui:text-muted"
      >
        <p class="ui:m-0 ui:font-medium ui:text-fg-2">Ask Nimbo Agent to build, run, or debug.</p>
        <p class="ui:m-0">
          Creates and edits cells, installs npm packages, runs code, and fixes errors live in this
          notebook. Type <span class="ui:font-mono ui:text-fg-2">/</span> for commands or
          <span class="ui:font-mono ui:text-fg-2">@</span> to attach cells, variables, or files.
        </p>
      </div>

      <!-- Pending edits to review (shown only when there are unreviewed agent edits) -->
      <section
        v-if="rows.length > 0"
        class="ui:flex ui:flex-col ui:gap-1 ui:border-t ui:border-border ui:pt-2"
      >
        <div class="ui:flex ui:items-center ui:gap-2 ui:px-0.5 ui:block-7">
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
        <ul
          aria-label="Agent edits to review"
          class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0"
        >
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
      </section>
    </div>

    <!-- Pinned interactive chat composer dock -->
    <div
      v-if="!readOnly"
      data-part="agent-composer"
      class="ui:relative ui:flex ui:shrink-0 ui:flex-col ui:gap-1.5 ui:border-t ui:border-border ui:bg-sheet ui:p-2"
    >
      <div v-if="selectedMentions.length > 0" class="ui:flex ui:flex-wrap ui:gap-1">
        <span
          v-for="chip in selectedMentions"
          :key="chip.key"
          data-part="agent-mention-chip"
          :data-kind="chip.mention.kind"
          class="ui:inline-flex ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-agent/40 ui:bg-agent-soft ui:px-1.5 ui:py-0.5 ui:font-mono ui:text-tiny ui:text-fg ui:max-inline-full"
        >
          <span class="ui:truncate">@{{ chip.chipLabel }}</span>
          <Tip :label="`Remove @${chip.chipLabel}`" side="top">
            <button
              type="button"
              :aria-label="`Remove @${chip.chipLabel}`"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:hover:text-fg"
              @click="removeMention(chip.key)"
            >
              <X class="ui:block-2.5 ui:inline-2.5" aria-hidden="true" />
            </button>
          </Tip>
        </span>
      </div>

      <p
        v-if="slashNotice !== null"
        role="status"
        aria-live="polite"
        data-part="agent-slash-notice"
        class="ui:m-0 ui:px-1 ui:text-tiny ui:text-muted"
      >
        {{ slashNotice }}
      </p>

      <div class="ui:relative">
        <AgentSlashMenu
          :open="slashOpen"
          :items="filteredSlashCommands"
          :active-index="activeSlashIndex"
          :empty-text="slashEmptyText"
          @select="selectSlashCommandByKey"
          @hover="(index) => (activeSlashIndex = index)"
        />
        <AgentMentionMenu
          :open="mentionOpen"
          :items="filteredMentions"
          :active-index="activeMentionIndex"
          :loading-variables="loadingVariables"
          @select="selectMention"
          @hover="(index) => (activeMentionIndex = index)"
        />
        <div
          class="ui:flex ui:items-end ui:gap-1.5 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-1.5 ui:has-focus-visible:border-agent/60"
        >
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
            :aria-activedescendant="activePopupOptionId"
            data-part="agent-prompt-input"
            aria-label="Ask Nimbo agent"
            :disabled="running"
            placeholder="Ask Nimbo Agent… (/ commands, @ mentions)"
            class="ui:max-h-32 ui:flex-1 ui:resize-none ui:border-0 ui:bg-transparent ui:px-1 ui:py-0.5 ui:font-sans ui:text-ui ui:text-fg ui:placeholder:text-muted ui:focus-visible:outline-transparent"
            @input="syncMentionToken"
            @click="syncMentionToken"
            @keydown="onKeydown"
            @keyup="onKeyup"
          />
          <Tip v-if="running" label="Stop agent" side="top">
            <button
              type="button"
              data-part="agent-stop"
              aria-label="Stop agent"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-err/40 ui:bg-err/10 ui:p-1.5 ui:text-err ui:hover:bg-err/20"
              @click="agent.cancel()"
            >
              <Square class="ui:fill-current ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </button>
          </Tip>
          <Tip v-else label="Send message" side="top">
            <button
              type="button"
              data-part="agent-send"
              aria-label="Send message"
              :disabled="draft.trim() === '' || !hasProvider"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-agent ui:p-1.5 ui:text-fill-fg ui:focus-on-fill ui:disabled:cursor-not-allowed ui:disabled:opacity-40"
              @click="submit"
            >
              <ArrowUp class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </button>
          </Tip>
        </div>
      </div>

      <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:text-tiny ui:text-muted">
        <template v-if="hasProvider">
          <label
            class="ui:inline-flex ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:py-0.5 ui:ps-1.5 ui:pe-1 ui:has-focus-visible:border-agent/60"
          >
            <span class="ui:visually-hidden">Agent provider</span>
            <ProviderIcon
              v-if="agent.selectedProvider !== null"
              :provider="agent.selectedProvider"
              class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3"
            />
            <select
              data-part="agent-provider-select"
              :value="agent.selectedProvider ?? ''"
              :disabled="running"
              class="ui:max-w-28 ui:cursor-pointer ui:border-0 ui:bg-transparent ui:p-0 ui:text-tiny ui:text-fg ui:focus-visible:outline-transparent"
              @change="onProviderChange"
            >
              <option v-for="p in agent.availableProviders" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
          </label>
          <label class="ui:inline-flex ui:items-center">
            <span class="ui:visually-hidden">Agent model</span>
            <select
              ref="modelSelect"
              data-part="agent-model-select"
              :value="agent.selectedModel ?? ''"
              :disabled="running"
              class="ui:max-w-36 ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1 ui:py-0.5 ui:text-tiny ui:text-fg"
              @change="onModelChange"
            >
              <option value="">{{ defaultModelLabel }}</option>
              <option v-for="m in providerModels" :key="m.id" :value="m.id">
                {{ m.label }}
              </option>
            </select>
          </label>
          <label v-if="agent.availableEfforts.length > 0" class="ui:inline-flex ui:items-center">
            <span class="ui:visually-hidden">Reasoning effort</span>
            <select
              data-part="agent-effort-select"
              :value="agent.selectedEffort ?? ''"
              :disabled="running"
              class="ui:max-w-24 ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1 ui:py-0.5 ui:text-tiny ui:text-fg"
              @change="onEffortChange"
            >
              <option v-for="level in agent.availableEfforts" :key="level" :value="level">
                {{ formatEffortLabel(level) }}
              </option>
            </select>
          </label>
          <Tip :label="scopeTip" side="top">
            <button
              type="button"
              data-part="agent-scope-toggle"
              :data-transport="selectedProviderInfo?.transport"
              :data-mcp="mcpConnected ? 'true' : 'false'"
              :disabled="running"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-fg-2 ui:hover:text-fg"
              @click="toggleScope"
            >
              <ShieldCheck
                v-if="agent.selectedScope === 'notebook' && !isCliFallback"
                class="ui:text-ok ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              <Terminal v-else class="ui:text-warn ui:block-3 ui:inline-3" aria-hidden="true" />
              {{ scopeLabel }}
            </button>
          </Tip>
          <div
            role="group"
            aria-label="Agent tool access"
            data-part="agent-tools-picker"
            class="ui:inline-flex ui:items-center ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-0.5"
          >
            <Tip
              label="Safe tools (core): curated 26 notebook tools — avoids destructive delete or secret writes"
              side="top"
            >
              <button
                type="button"
                data-part="agent-tools-core"
                :aria-pressed="agent.selectedTools === 'core'"
                :disabled="running"
                :class="[
                  'ui:cursor-pointer ui:rounded-small ui:border-0 ui:px-1.5 ui:py-0.25 ui:text-tiny ui:disabled:cursor-default ui:disabled:opacity-50',
                  agent.selectedTools === 'core'
                    ? 'ui:bg-sheet ui:font-medium ui:text-fg'
                    : 'ui:bg-transparent ui:text-muted ui:hover:text-fg',
                ]"
                @click="void agent.setTools('core')"
              >
                Safe tools
              </button>
            </Tip>
            <Tip
              label="Full tools (all): unrestricted tool registry including notebook delete and secret writes"
              side="top"
            >
              <button
                type="button"
                data-part="agent-tools-all"
                :aria-pressed="agent.selectedTools === 'all'"
                :disabled="running"
                :class="[
                  'ui:cursor-pointer ui:rounded-small ui:border-0 ui:px-1.5 ui:py-0.25 ui:text-tiny ui:disabled:cursor-default ui:disabled:opacity-50',
                  agent.selectedTools === 'all'
                    ? 'ui:bg-warn-soft ui:font-medium ui:text-warn-text'
                    : 'ui:bg-transparent ui:text-muted ui:hover:text-fg',
                ]"
                @click="void agent.setTools('all')"
              >
                Full tools
              </button>
            </Tip>
          </div>
          <Tip
            v-if="canAutoInstallMcp && agent.selectedProvider !== null"
            label="Configure Nimbo MCP server for this CLI"
            side="top"
          >
            <button
              type="button"
              data-part="agent-install-mcp"
              :disabled="running || agent.installingMcp"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-agent/40 ui:bg-agent-soft ui:px-1.5 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg ui:hover:border-agent ui:disabled:cursor-default ui:disabled:opacity-50"
              @click="onInstallMcp"
            >
              <LoaderCircle
                v-if="agent.installingMcp"
                class="ui:text-agent ui:block-3 ui:inline-3 ui:motion-safe:animate-spin"
                aria-hidden="true"
              />
              <Plug v-else class="ui:text-agent ui:block-3 ui:inline-3" aria-hidden="true" />
              {{ agent.installingMcp ? "Connecting…" : "Connect MCP" }}
            </button>
          </Tip>
        </template>
        <template v-else>
          <span class="ui:text-tiny">No local agent CLI found.</span>
          <button
            type="button"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border ui:bg-ground ui:px-1.5 ui:py-0.5 ui:text-tiny ui:text-fg ui:hover:bg-well"
            @click="openSettings"
          >
            <Settings class="ui:block-3 ui:inline-3" aria-hidden="true" />
            Configure
          </button>
        </template>
      </div>
    </div>
  </div>
</template>
