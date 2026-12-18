<!-- AgentView: full interactive chat side panel for driving the notebook live with local CLI or HTTP agents,
     featuring unified Mode/Scope/Tools popover, ranked fuzzy @ mentions, live selection pill, non-blocking
     follow-up queue, Shift+Tab mode cycling, prompt history, /context transparency, and memoized turn cards. -->
<script setup lang="ts">
import type {
  AgentMention,
  AgentMode,
  AgentProviderId,
  AgentSelection,
  AgentTurn,
  Binding,
  Cell,
  CellId,
} from "@jsnb/core";
import {
  ArrowUp,
  AtSign,
  CornerDownLeft,
  Layers,
  ListPlus,
  Settings,
  Square,
  SquarePen,
  X,
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import type { CellDisplayMeta } from "../agent/cellMeta";
import {
  cellDisplayMeta,
  cellHasError,
  formatSelectionRange,
  selectionKey,
} from "../agent/cellMeta";
import ContextChip from "../agent/ContextChip.vue";
import SelectionPill from "../agent/SelectionPill.vue";
import { plural } from "../app/models";
import { runsOff } from "../app/useShell";
import { linesOf, overOf, pendingEdit, whenOf, whoOf } from "../cells/agentEdit";
import { useCellNames } from "../cells/names";
import { useDispatcher } from "../commands/dispatch";
import { remPx } from "../composables/useResize";
import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import type { EditorSelection } from "../store/fold";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import { useWorkspaceStore } from "../store/workspace";
import AgentMentionMenu from "./AgentMentionMenu.vue";
import AgentModeMenu from "./AgentModeMenu.vue";
import type { SlashCommandIcon } from "./AgentSlashMenu.vue";
import AgentSlashMenu from "./AgentSlashMenu.vue";
import AgentTurnCard from "./AgentTurnCard.vue";
import { loadAgentMarkdown } from "./agentMarkdown";
import ProviderIcon from "./ProviderIcon.vue";
import { rowAction, rowButton, wordButton } from "./rows";
import type { MentionCandidate, MentionGroup, MentionToken } from "./useMentionPicker";
import {
  buildMentionCandidates,
  extractMentionToken,
  rankAndGroupMentions,
} from "./useMentionPicker";
import ViewHead from "./ViewHead.vue";

type SelectedMention = {
  readonly key: string;
  readonly chipLabel: string;
  readonly detail: string;
  readonly mention: AgentMention;
};

type SlashCommandAction =
  | { readonly kind: "mode"; readonly mode: AgentMode }
  | { readonly kind: "context" }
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

type QuickAction = {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly mode?: AgentMode;
  readonly mentions?: readonly AgentMention[];
  readonly useSelection?: boolean;
};

const MAX_LCS_LINES = 250;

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
const contextBanner = ref<string | null>(null);
let slashNoticeTimer: ReturnType<typeof setTimeout> | null = null;
const liveBindings = shallowRef<readonly Binding[]>([]);
const loadingVariables = ref(false);

const historyCursor = ref<number | null>(null);
const stashedDraft = ref("");

const pendingTurnAction = ref<string | null>(null);
const acceptedTurns = ref<ReadonlySet<string>>(new Set());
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

const cellMetaById = computed<ReadonlyMap<CellId, CellDisplayMeta>>(() => {
  const map = new Map<CellId, CellDisplayMeta>();
  for (let i = 0; i < store.cellsInOrder.length; i += 1) {
    const cell = store.cellsInOrder[i];
    if (cell === undefined) continue;
    const diagCount = store.mirror.diagnostics.get(cell.id)?.length ?? 0;
    const execErr = store.lastExecutionOf(cell.id)?.error !== undefined;
    const base = cellDisplayMeta(cell, i + 1, names.value.get(cell.id), diagCount);
    map.set(cell.id, execErr && !base.hasError ? { ...base, hasError: true } : base);
  }
  return map;
});

function diffLineSummary(previousSource: string, currentSource: string): string {
  const prev = previousSource === "" ? [] : previousSource.split("\n");
  const curr = currentSource === "" ? [] : currentSource.split("\n");

  let common = 0;
  if (prev.length <= MAX_LCS_LINES && curr.length <= MAX_LCS_LINES) {
    let row = new Uint16Array(curr.length + 1);
    for (let i = 1; i <= prev.length; i += 1) {
      const next = new Uint16Array(curr.length + 1);
      const prevLine = prev[i - 1];
      for (let j = 1; j <= curr.length; j += 1) {
        if (prevLine === curr[j - 1]) {
          next[j] = (row[j - 1] ?? 0) + 1;
        } else {
          const up = row[j] ?? 0;
          const left = next[j - 1] ?? 0;
          next[j] = up > left ? up : left;
        }
      }
      row = next;
    }
    common = row[curr.length] ?? 0;
  } else {
    const counts = new Map<string, number>();
    for (const line of prev) counts.set(line, (counts.get(line) ?? 0) + 1);
    for (const line of curr) {
      const count = counts.get(line) ?? 0;
      if (count > 0) {
        common += 1;
        counts.set(line, count - 1);
      }
    }
  }

  const added = curr.length - common;
  const removed = prev.length - common;
  if (added === 0 && removed === 0) return "";
  if (removed === 0) return `+${String(added)}`;
  if (added === 0) return `-${String(removed)}`;
  return `+${String(added)}/-${String(removed)}`;
}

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

const activeSelection = computed<{
  readonly selection: EditorSelection;
  readonly pinned: boolean;
  readonly key: string;
} | null>(() => {
  if (agent.pinnedSelection !== null) {
    return {
      selection: agent.pinnedSelection,
      pinned: true,
      key: selectionKey(agent.pinnedSelection),
    };
  }
  const live = ui.editorSelection;
  if (live === null) return null;
  const key = selectionKey(live);
  if (key === agent.dismissedSelectionKey) return null;
  return { selection: live, pinned: false, key };
});

const activeSelectionCellLabel = computed(() => {
  const current = activeSelection.value;
  if (current === null) return undefined;
  return cellMetaById.value.get(current.selection.cell)?.label ?? current.selection.cell;
});

const composerPlaceholder = computed(() =>
  running.value
    ? "Queue a follow-up… (Enter to queue, Cmd/Ctrl Enter to send now)"
    : "Ask Nimbo Agent… (/ commands, @ mentions)",
);

const slashQuery = computed<string | null>(() => {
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
    mentionDismissedAt.value !== mentionToken.value.start,
);

const allMentionCandidates = computed<readonly MentionCandidate[]>(() =>
  buildMentionCandidates({
    cells: store.cellsInOrder,
    names: names.value,
    diagnostics: store.mirror.diagnostics,
    executions: store.mirror.executions,
    graph: store.mirror.graph,
    liveBindings: liveBindings.value,
    notebooks: workspace.info?.notebooks ?? [],
    currentPath: store.mirror.notebook?.path,
  }),
);

const mentionPicker = computed<{
  readonly items: readonly MentionCandidate[];
  readonly groups: readonly MentionGroup[];
}>(() => {
  const token = mentionToken.value;
  if (token === null) return { items: [], groups: [] };
  return rankAndGroupMentions(allMentionCandidates.value, token.query);
});

const filteredMentions = computed(() => mentionPicker.value.items);
const groupedMentions = computed(() => mentionPicker.value.groups);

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

  const baseItems: SlashCommandCandidate[] = [
    {
      key: "plan",
      command: "/plan",
      description: "Switch to Plan mode (read-only step-by-step planning)",
      icon: "plan",
      badge: agent.selectedMode === "plan" ? "active" : undefined,
      active: agent.selectedMode === "plan",
      searchText: "plan mode readonly architect design",
      action: { kind: "mode", mode: "plan" },
    },
    {
      key: "ask",
      command: "/ask",
      description: "Switch to Ask mode (read-only questions)",
      icon: "ask",
      badge: agent.selectedMode === "ask" ? "active" : undefined,
      active: agent.selectedMode === "ask",
      searchText: "ask mode readonly question",
      action: { kind: "mode", mode: "ask" },
    },
    {
      key: "context",
      command: "/context",
      description: "Show active notebook context, selection, and mode",
      icon: "context",
      searchText: "context summary cells selection mentions scope",
      action: { kind: "context" },
    },
  ];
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

const quickActions = computed<readonly QuickAction[]>(() => {
  const actions: QuickAction[] = [];

  for (let i = store.cellsInOrder.length - 1; i >= 0; i -= 1) {
    const cell = store.cellsInOrder[i];
    if (cell === undefined) continue;
    const meta = cellMetaById.value.get(cell.id);
    if (meta?.hasError === true) {
      actions.push({
        id: "fix-error",
        label: `Fix ${meta.label} error`,
        prompt: `Fix the error in ${meta.tag} and verify that the cell runs cleanly.`,
        mentions: [{ kind: "cell", cell: cell.id }, { kind: "errors" }],
      });
      break;
    }
  }

  if (activeSelection.value !== null) {
    actions.push(
      {
        id: "explain-selection",
        label: "Explain selection",
        prompt: "Explain the selected code and how it fits into this notebook.",
        mode: "ask",
        useSelection: true,
      },
      {
        id: "refactor-selection",
        label: "Refactor selection",
        prompt: "Refactor the selected code for clarity and correctness.",
        useSelection: true,
      },
    );
  }

  if (actions.length === 0) {
    actions.push(
      {
        id: "summarize-notebook",
        label: "Summarize notebook",
        prompt: "Summarize what this notebook computes and how its cells depend on each other.",
        mode: "ask",
      },
      {
        id: "run-verify",
        label: "Run & verify all",
        prompt:
          "Run all cells in this notebook and verify that everything succeeds without errors.",
      },
    );
  }

  return actions;
});

const composerMentionChips = computed(() =>
  selectedMentions.value.map((chip) => {
    if (chip.mention.kind === "cell") {
      const meta = cellMetaById.value.get(chip.mention.cell);
      return {
        key: chip.key,
        kind: "cell" as const,
        label: meta?.tag ?? `@${chip.chipLabel}`,
        detail: meta?.title !== "" ? meta?.title : chip.detail,
        cellType: meta?.type,
        hasError: meta?.hasError ?? false,
        title:
          meta !== undefined && meta.title !== "" ? `${meta.label}: ${meta.title}` : chip.detail,
        clickable: true,
        cellId: chip.mention.cell,
      };
    }
    if (chip.mention.kind === "errors") {
      const errorCells = countErrorCells();
      return {
        key: chip.key,
        kind: "errors" as const,
        label: "@errors",
        detail: errorCells > 0 ? String(errorCells) : undefined,
        cellType: undefined,
        hasError: errorCells > 0,
        title: chip.detail,
        clickable: false,
        cellId: undefined,
      };
    }
    return {
      key: chip.key,
      kind: chip.mention.kind,
      label: `@${chip.chipLabel}`,
      detail: chip.detail !== "" ? chip.detail : undefined,
      cellType: undefined,
      hasError: false,
      title: chip.detail,
      clickable: false,
      cellId: undefined,
    };
  }),
);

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

function countErrorCells(): number {
  let count = 0;
  for (const cell of store.cellsInOrder) {
    const diagCount = store.mirror.diagnostics.get(cell.id)?.length ?? 0;
    if (cellHasError(cell, diagCount) || store.lastExecutionOf(cell.id)?.error !== undefined) {
      count += 1;
    }
  }
  return count;
}

function buildContextSummary(): string {
  const parts: string[] = [];
  const totalCells = store.cellsInOrder.length;
  const errorCells = countErrorCells();
  parts.push(
    errorCells > 0
      ? `${plural(totalCells, "cell")} (${plural(errorCells, "error")})`
      : plural(totalCells, "cell"),
  );

  const sel = activeSelection.value;
  if (sel !== null) {
    const label = activeSelectionCellLabel.value ?? sel.selection.cell;
    parts.push(`Selection: ${label} · ${formatSelectionRange(sel.selection)}`);
  }

  if (selectedMentions.value.length > 0) {
    const tags = selectedMentions.value.map((m) => `@${m.chipLabel}`).join(", ");
    parts.push(`Attached: ${tags}`);
  }

  const modeWord =
    agent.selectedMode === "plan" ? "Plan" : agent.selectedMode === "ask" ? "Ask" : "Agent";
  const scopeWord =
    agent.selectedScope === "workspace"
      ? "Workspace"
      : mcpConnected.value
        ? "Notebook (MCP)"
        : isCliFallback.value
          ? "Notebook (CLI)"
          : "Notebook";
  const toolsWord = agent.selectedTools === "all" ? "Full tools" : "Safe tools";
  parts.push(`Mode: ${modeWord} / ${scopeWord} / ${toolsWord}`);
  return `Context: ${parts.join(" · ")}`;
}

function modeAnnouncement(mode: AgentMode): string {
  if (mode === "plan") return "Mode: Plan — read-only planning";
  if (mode === "ask") return "Mode: Ask — read-only Q&A";
  return "Mode: Agent — edit, run, and verify cells";
}

function toAgentSelection(sel: EditorSelection | null | undefined): AgentSelection | undefined {
  if (sel === null || sel === undefined) return undefined;
  return {
    cell: sel.cell,
    startLine: sel.startLine,
    endLine: sel.endLine,
    startCol: sel.startCol,
    endCol: sel.endCol,
    text: sel.text,
  };
}

function resizeTextarea(): void {
  const el = input.value;
  if (el === null) return;
  if (draft.value === "") {
    el.style.blockSize = "";
    return;
  }
  el.style.blockSize = "auto";
  if (el.scrollHeight > 0) {
    el.style.blockSize = `${String(el.scrollHeight)}px`;
  }
}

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
    ...(turn.selection === undefined ? {} : { selection: turn.selection }),
    ...(turn.mentions === undefined ? {} : { mentions: turn.mentions }),
    ...(turn.mode === undefined ? {} : { mode: turn.mode }),
    provider,
    model: null,
    effort: null,
  });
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
  const meta =
    cellMetaById.value.get(cell.id) ?? cellDisplayMeta(cell, index + 1, names.value.get(cell.id));
  const chipLabel = meta.tag.slice(1);
  const key = `cell:${cell.id}`;
  const detail = meta.title !== "" ? meta.title : cell.type;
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
  if (cmd.kind === "mode") {
    agent.setMode(cmd.mode);
    draft.value = "";
    showSlashNotice(modeAnnouncement(cmd.mode));
    focusComposerAtEnd();
    return;
  }
  if (cmd.kind === "context") {
    draft.value = "";
    contextBanner.value = buildContextSummary();
    focusComposerAtEnd();
    return;
  }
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
    contextBanner.value = null;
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

function onImplementPlan(): void {
  if (running.value || readOnly.value || !hasProvider.value) return;
  agent.setMode("agent");
  scrollToBottom(true);
  void agent.send("Implement the approved plan above.", { mode: "agent" });
}

function runQuickAction(quick: QuickAction): void {
  if (running.value || readOnly.value || !hasProvider.value) return;
  const mode = quick.mode ?? agent.selectedMode;
  if (quick.mode !== undefined) agent.setMode(quick.mode);
  const sel = quick.useSelection ? toAgentSelection(activeSelection.value?.selection) : undefined;
  if (quick.useSelection && agent.pinnedSelection !== null) agent.clearPinnedSelection();
  scrollToBottom(true);
  void agent.send(quick.prompt, {
    mode,
    ...(sel === undefined ? {} : { selection: sel }),
    ...(quick.mentions !== undefined && quick.mentions.length > 0
      ? { mentions: quick.mentions }
      : {}),
  });
}

function dismissActiveSelection(): void {
  const current = activeSelection.value;
  if (current === null) return;
  if (current.pinned) {
    agent.clearPinnedSelection();
  } else {
    agent.dismissSelection(current.key);
  }
}

function syncMentionToken(): void {
  const el = input.value;
  if (el === null) {
    mentionToken.value = null;
    return;
  }
  const token = extractMentionToken(draft.value, el.selectionStart);
  if (token === null) {
    mentionToken.value = null;
    mentionDismissedAt.value = null;
    return;
  }
  if (mentionDismissedAt.value !== null && mentionDismissedAt.value !== token.start) {
    mentionDismissedAt.value = null;
  }
  mentionToken.value = token;
  activeMentionIndex.value = 0;
}

function onInput(): void {
  historyCursor.value = null;
  syncMentionToken();
  resizeTextarea();
}

function insertAtTrigger(): void {
  const el = input.value;
  const current = draft.value;
  const start = el?.selectionStart ?? current.length;
  const end = el?.selectionEnd ?? current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const needsSpace = before.length > 0 && !/\s$/u.test(before);
  const inserted = needsSpace ? " @" : "@";
  draft.value = `${before}${inserted}${after}`;
  mentionDismissedAt.value = null;
  const caret = before.length + inserted.length;
  void nextTick(() => {
    const target = input.value;
    if (target !== null) {
      target.focus();
      target.setSelectionRange(caret, caret);
    }
    syncMentionToken();
    resizeTextarea();
  });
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
      resizeTextarea();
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

function parseInlineSlashMode(raw: string): {
  readonly handled: boolean;
  readonly text: string;
  readonly mode: AgentMode;
} {
  const trimmed = raw.trim();
  if (/^\/context$/iu.test(trimmed)) {
    draft.value = "";
    contextBanner.value = buildContextSummary();
    return { handled: true, text: "", mode: agent.selectedMode };
  }
  const modeMatch = /^\/(plan|ask)(?:\s+([\s\S]+))?$/iu.exec(trimmed);
  if (modeMatch !== null) {
    const targetMode: AgentMode = modeMatch[1]?.toLowerCase() === "plan" ? "plan" : "ask";
    const rest = (modeMatch[2] ?? "").trim();
    agent.setMode(targetMode);
    if (rest === "") {
      draft.value = "";
      showSlashNotice(modeAnnouncement(targetMode));
      return { handled: true, text: "", mode: targetMode };
    }
    return { handled: false, text: rest, mode: targetMode };
  }
  return { handled: false, text: trimmed, mode: agent.selectedMode };
}

function consumeComposerPayload(): {
  readonly rawDraft: string;
  readonly text: string;
  readonly mode: AgentMode;
  readonly chips: readonly SelectedMention[];
  readonly pinnedBackup: EditorSelection | null;
  readonly selection?: AgentSelection;
} | null {
  const rawDraft = draft.value;
  if (rawDraft.trim() === "") return null;
  const parsed = parseInlineSlashMode(rawDraft);
  if (parsed.handled || parsed.text === "") return null;

  const chips = selectedMentions.value;
  const pinnedBackup = agent.pinnedSelection;
  const selection = toAgentSelection(activeSelection.value?.selection);

  draft.value = "";
  selectedMentions.value = [];
  mentionToken.value = null;
  mentionDismissedAt.value = null;
  historyCursor.value = null;
  if (pinnedBackup !== null) agent.clearPinnedSelection();
  void nextTick(resizeTextarea);

  return {
    rawDraft,
    text: parsed.text,
    mode: parsed.mode,
    chips,
    pinnedBackup,
    ...(selection === undefined ? {} : { selection }),
  };
}

async function submit(): Promise<void> {
  if (readOnly.value || !hasProvider.value) return;
  if (running.value) {
    enqueueCurrentDraft();
    return;
  }
  const payload = consumeComposerPayload();
  if (payload === null) return;
  scrollToBottom(true);
  const ok = await agent.send(payload.text, {
    mode: payload.mode,
    ...(payload.selection === undefined ? {} : { selection: payload.selection }),
    ...(payload.chips.length > 0 ? { mentions: payload.chips.map((c) => c.mention) } : {}),
  });
  if (!ok) {
    draft.value = payload.rawDraft;
    selectedMentions.value = payload.chips;
    if (payload.pinnedBackup !== null) agent.pinSelection(payload.pinnedBackup);
  }
}

function enqueueCurrentDraft(): void {
  if (readOnly.value || !hasProvider.value) return;
  const payload = consumeComposerPayload();
  if (payload === null) return;
  agent.enqueuePrompt({
    text: payload.text,
    mode: payload.mode,
    ...(payload.selection === undefined ? {} : { selection: payload.selection }),
    ...(payload.chips.length > 0 ? { mentions: payload.chips.map((c) => c.mention) } : {}),
  });
}

async function submitNow(): Promise<void> {
  if (readOnly.value || !hasProvider.value) return;
  const payload = consumeComposerPayload();
  if (payload === null) return;
  scrollToBottom(true);
  await agent.sendNow({
    text: payload.text,
    mode: payload.mode,
    ...(payload.selection === undefined ? {} : { selection: payload.selection }),
    ...(payload.chips.length > 0 ? { mentions: payload.chips.map((c) => c.mention) } : {}),
  });
}

function onSendQueuedNow(id: string): void {
  scrollToBottom(true);
  void agent.sendNow(id);
}

function navigateHistory(direction: -1 | 1): boolean {
  const el = input.value;
  if (el === null) return false;
  const prompts = turns.value.map((t) => t.prompt);
  if (prompts.length === 0) return false;

  if (direction === -1) {
    if (el.selectionStart !== 0 || el.selectionEnd !== 0) return false;
    if (historyCursor.value === null) {
      stashedDraft.value = draft.value;
      historyCursor.value = prompts.length - 1;
    } else if (historyCursor.value > 0) {
      historyCursor.value -= 1;
    } else {
      return false;
    }
    draft.value = prompts[historyCursor.value] ?? "";
    void nextTick(() => {
      const target = input.value;
      if (target !== null) target.setSelectionRange(0, 0);
      resizeTextarea();
    });
    return true;
  }

  if (historyCursor.value === null) return false;
  if (el.selectionStart !== draft.value.length || el.selectionEnd !== draft.value.length) {
    return false;
  }
  if (historyCursor.value < prompts.length - 1) {
    historyCursor.value += 1;
    draft.value = prompts[historyCursor.value] ?? "";
  } else {
    historyCursor.value = null;
    draft.value = stashedDraft.value;
  }
  void nextTick(() => {
    const target = input.value;
    if (target !== null) {
      const end = target.value.length;
      target.setSelectionRange(end, end);
    }
    resizeTextarea();
  });
  return true;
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
  void nextTick(resizeTextarea);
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

  if (event.key === "Tab" && event.shiftKey && !event.isComposing) {
    event.preventDefault();
    const nextMode = agent.cycleMode();
    showSlashNotice(modeAnnouncement(nextMode));
    return;
  }

  if (
    event.key === "ArrowUp" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey
  ) {
    if (navigateHistory(-1)) {
      event.preventDefault();
      return;
    }
  }

  if (
    event.key === "ArrowDown" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey
  ) {
    if (navigateHistory(1)) {
      event.preventDefault();
      return;
    }
  }

  if (event.key === "Enter" && !event.isComposing) {
    if (running.value && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submitNow();
      return;
    }
    if (!event.shiftKey) {
      event.preventDefault();
      if (running.value) {
        enqueueCurrentDraft();
      } else {
        void submit();
      }
    }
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

function openCellDiff(cell: CellId): void {
  act(cell, "ui.cell.agentDiff");
}

function openSecrets(): void {
  void dispatcher.dispatch("ui.panel.open", { which: "secrets" });
}
</script>

<template>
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
        <AgentTurnCard
          v-for="turn in turns"
          :key="turn.id"
          :turn="turn"
          :render-markdown="renderMarkdown"
          :cell-meta-by-id="cellMetaById"
          :diff-summary-by-id="diffSummaryById"
          :other-providers="otherProviders(turn.provider)"
          :running="running"
          :read-only="readOnly"
          :pending-action="pendingTurnAction === turn.id"
          :accepted="isTurnAccepted(turn)"
          @jump-cell="jumpCell"
          @open-diff="openCellDiff"
          @retry-with-provider="(provider) => retryWithProvider(turn, provider)"
          @accept-turn="onAcceptTurn(turn.id)"
          @revert-turn="onRevertTurn(turn.id)"
          @implement-plan="onImplementPlan"
          @open-secrets="openSecrets"
        />
      </div>

      <div
        v-else
        class="ui:flex ui:flex-1 ui:flex-col ui:items-start ui:justify-center ui:gap-2 ui:px-1 ui:py-4 ui:text-tiny ui:text-muted"
      >
        <p class="ui:m-0 ui:font-medium ui:text-fg-2">Ask Nimbo Agent to build, run, or debug.</p>
        <p class="ui:m-0">
          Creates and edits cells, installs npm packages, runs code, and fixes errors live in this
          notebook. Type <span class="ui:font-mono ui:text-fg-2">/</span> for commands,
          <span class="ui:font-mono ui:text-fg-2">@</span> to attach context, or
          <span class="ui:font-mono ui:text-fg-2">Shift+Tab</span> to switch mode.
        </p>
        <div
          v-if="!readOnly && quickActions.length > 0"
          data-part="agent-quick-actions"
          class="ui:flex ui:flex-wrap ui:gap-1.5 ui:pt-1"
        >
          <button
            v-for="quick in quickActions"
            :key="quick.id"
            type="button"
            data-part="agent-quick-action"
            :data-action="quick.id"
            :disabled="!hasProvider || running"
            class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-border-2 ui:bg-ground ui:px-2 ui:py-1 ui:text-tiny ui:font-medium ui:text-fg-2 ui:hover:border-agent/60 ui:hover:text-fg ui:disabled:cursor-default ui:disabled:opacity-50 ui:motion-safe:transition-colors"
            @click="runQuickAction(quick)"
          >
            {{ quick.label }}
          </button>
        </div>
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
      <!-- Queued follow-up prompts -->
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
          <span class="ui:shrink-0 ui:font-medium ui:text-muted">Queued:</span>
          <span class="ui:flex-1 ui:truncate ui:text-fg ui:min-inline-0"> "{{ item.text }}" </span>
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
            @click="onSendQueuedNow(item.id)"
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

      <!-- Structured context pills: active selection pill + attached @mentions -->
      <div
        v-if="activeSelection !== null || composerMentionChips.length > 0"
        data-part="agent-context-strip"
        class="ui:flex ui:flex-wrap ui:items-center ui:gap-1"
      >
        <SelectionPill
          v-if="activeSelection !== null"
          :selection="activeSelection.selection"
          :cell-label="activeSelectionCellLabel"
          :pinned="activeSelection.pinned"
          clickable
          removable
          @select="jumpCell(activeSelection.selection.cell)"
          @remove="dismissActiveSelection"
        />
        <ContextChip
          v-for="chip in composerMentionChips"
          :key="chip.key"
          :kind="chip.kind"
          :label="chip.label"
          :detail="chip.detail"
          :cell-type="chip.cellType"
          :has-error="chip.hasError"
          :title="chip.title"
          :clickable="chip.clickable"
          removable
          @select="chip.cellId !== undefined ? jumpCell(chip.cellId) : undefined"
          @remove="removeMention(chip.key)"
        />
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
          :groups="groupedMentions"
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
            :placeholder="composerPlaceholder"
            class="ui:flex-1 ui:resize-none ui:overflow-y-auto ui:border-0 ui:bg-transparent ui:px-1 ui:py-0.5 ui:font-sans ui:text-ui ui:text-fg ui:max-block-36 ui:placeholder:text-muted ui:focus-visible:outline-transparent"
            @input="onInput"
            @click="syncMentionToken"
            @keydown="onKeydown"
            @keyup="onKeyup"
          />
          <div class="ui:flex ui:shrink-0 ui:items-center ui:gap-1">
            <Tip
              v-if="running && draft.trim() !== '' && hasProvider"
              label="Queue follow-up (Enter)"
              side="top"
            >
              <button
                type="button"
                data-part="agent-queue-send"
                aria-label="Queue follow-up"
                class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-agent/40 ui:bg-agent-soft ui:p-1.5 ui:text-agent ui:hover:border-agent"
                @click="enqueueCurrentDraft"
              >
                <ListPlus class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
              </button>
            </Tip>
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
      </div>

      <div class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:text-tiny ui:text-muted">
        <template v-if="hasProvider">
          <AgentModeMenu
            :mode="agent.selectedMode"
            :scope="agent.selectedScope"
            :tools="agent.selectedTools"
            :mcp-connected="mcpConnected"
            :is-cli-fallback="isCliFallback"
            :can-auto-install-mcp="canAutoInstallMcp && agent.selectedProvider !== null"
            :installing-mcp="agent.installingMcp"
            @update:mode="agent.setMode"
            @update:scope="agent.setScope"
            @update:tools="(tools) => void agent.setTools(tools)"
            @install-mcp="onInstallMcp"
          />
          <Tip label="Add context (@cell, @errors, @variable, @file)" side="top">
            <button
              type="button"
              data-part="agent-add-context"
              aria-label="Add context"
              class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-border ui:bg-ground ui:p-0.5 ui:text-muted ui:hover:border-border-2 ui:hover:text-fg"
              @click="insertAtTrigger"
            >
              <AtSign class="ui:block-3 ui:inline-3" aria-hidden="true" />
            </button>
          </Tip>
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
