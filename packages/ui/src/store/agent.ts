// Pinia store for the live in-UI notebook agent: detected providers, per-provider model lists,
// active run status, inline cell prompt, turn checkpoints, and prompt/cancel/reset actions.
import type {
  AgentAccess,
  AgentMention,
  AgentMode,
  AgentModelInfo,
  AgentProviderId,
  AgentProviderInfo,
  AgentSelection,
  CellId,
} from "@jsnb/core";
import {
  agentAcceptTurn,
  agentCancel,
  agentInstallMcp,
  agentModels,
  agentPrompt,
  agentProviders,
  agentReset,
  agentRevertTurn,
  agentState,
  settingsSet,
} from "@jsnb/core";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import type { EditorSelection } from "./fold.js";
import { useNotebookStore } from "./notebook.js";
import { useSettingsStore } from "./settings.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

export type AgentSendOptions = {
  readonly cell?: CellId;
  readonly selection?: AgentSelection;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly mentions?: readonly AgentMention[];
  readonly provider?: AgentProviderId;
  readonly access?: AgentAccess;
  readonly mode?: AgentMode;
};

export type QueuedAgentPrompt = {
  readonly id: string;
  readonly text: string;
  readonly cell?: CellId;
  readonly selection?: AgentSelection;
  readonly mentions?: readonly AgentMention[];
  readonly mode?: AgentMode;
};

const modeOrder: readonly AgentMode[] = ["agent", "plan", "ask"];
const maxSelectionChars = 50_000;

function toWireSelection(selection: AgentSelection): AgentSelection | undefined {
  const text = selection.text.slice(0, maxSelectionChars);
  if (text.length === 0) return undefined;
  return {
    cell: selection.cell,
    startLine: selection.startLine,
    endLine: selection.endLine,
    ...(selection.startCol === undefined ? {} : { startCol: selection.startCol }),
    ...(selection.endCol === undefined ? {} : { endCol: selection.endCol }),
    text,
  };
}

export const useAgentStore = defineStore("agent", () => {
  const session = useSessionStore();
  const notebook = useNotebookStore();
  const settings = useSettingsStore();
  const ui = useUiStore();

  const providers = ref<readonly AgentProviderInfo[]>([]);
  const selectedProvider = ref<AgentProviderId | null>(null);
  const selectedMode = ref<AgentMode>("agent");
  const modelsByProvider = ref<Partial<Record<AgentProviderId, readonly AgentModelInfo[]>>>({});
  const selectedModel = ref<string | null>(null);
  const selectedEffort = ref<string | null>(null);
  const effortByModel = new Map<string, string>();
  const loadingProviders = ref(false);
  const loadingModels = ref(false);
  const installingMcp = ref(false);
  const sending = ref(false);
  const inlineCell = ref<CellId | null>(null);
  const inlineSelection = ref<EditorSelection | null>(null);
  const pinnedSelection = ref<EditorSelection | null>(null);
  const dismissedSelectionKey = ref<string | null>(null);
  const queuedPrompts = ref<readonly QueuedAgentPrompt[]>([]);
  let queueSeq = 0;
  let pendingImmediate: QueuedAgentPrompt | null = null;
  const focusNonce = ref(0);
  const panelOpen = computed(() => ui.layout.side.open && ui.layout.side.view === "agent");

  const state = computed(() => notebook.mirror.agent);
  const availableProviders = computed(() => providers.value.filter((p) => p.available));
  const selectedAccess = computed<AgentAccess>(() => {
    const value = settings.valueOf("agent.access");
    return value === "workspace" || value === "full" ? value : "notebook";
  });

  /** Kept in the user's settings: shown at once, taken back when the daemon refuses it. */
  async function setAccess(access: AgentAccess): Promise<void> {
    const prev = settings.values["agent.access"];
    settings.values = {
      ...settings.values,
      "agent.access": { ...prev, value: access, source: "user", user: access },
    };
    const current = session.current;
    if (current === null) return;
    try {
      await current.client.call(settingsSet, {
        key: "agent.access",
        value: access,
        scope: "user",
      });
    } catch {
      const next = { ...settings.values };
      if (prev === undefined) Reflect.deleteProperty(next, "agent.access");
      else next["agent.access"] = prev;
      settings.values = next;
    }
  }

  const activeModelInfo = computed<AgentModelInfo | null>(() => {
    const provider = selectedProvider.value;
    if (provider === null) return null;
    const models = modelsByProvider.value[provider] ?? [];
    if (models.length === 0) return null;
    if (selectedModel.value !== null) {
      return models.find((m) => m.id === selectedModel.value) ?? null;
    }
    const configured = settings.valueOf("agent.model");
    if (typeof configured === "string" && configured.trim() !== "") {
      const match = models.find((m) => m.id === configured.trim());
      if (match !== undefined) return match;
    }
    if (models.length === 1) return models[0] ?? null;
    const withDefault = models.filter(
      (m) => m.efforts !== undefined && m.efforts.length > 0 && m.defaultEffort !== undefined,
    );
    if (withDefault.length === 1) return withDefault[0] ?? null;
    return null;
  });

  const availableEfforts = computed<readonly string[]>(() => activeModelInfo.value?.efforts ?? []);

  function effortCacheKey(provider: AgentProviderId, modelId: string): string {
    return `${provider}:${modelId}`;
  }

  function syncEffortForModel(model: AgentModelInfo | null): void {
    const efforts = model?.efforts;
    if (model === null || efforts === undefined || efforts.length === 0) {
      selectedEffort.value = null;
      return;
    }
    const provider = selectedProvider.value;
    const saved =
      provider !== null ? effortByModel.get(effortCacheKey(provider, model.id)) : undefined;
    if (saved !== undefined && efforts.includes(saved)) {
      selectedEffort.value = saved;
      return;
    }
    if (selectedEffort.value !== null && efforts.includes(selectedEffort.value)) {
      return;
    }
    selectedEffort.value =
      model.defaultEffort !== undefined && efforts.includes(model.defaultEffort)
        ? model.defaultEffort
        : (efforts[0] ?? null);
  }

  function setEffort(effort: string | null): void {
    const efforts = availableEfforts.value;
    if (effort === null || effort === "" || !efforts.includes(effort)) {
      selectedEffort.value = null;
      return;
    }
    selectedEffort.value = effort;
    const provider = selectedProvider.value;
    const model = activeModelInfo.value;
    if (provider !== null && model !== null) {
      effortByModel.set(effortCacheKey(provider, model.id), effort);
    }
  }

  const inFlightModels = new Map<AgentProviderId, Promise<readonly AgentModelInfo[]>>();

  async function refreshProviders(applyDefault = false): Promise<void> {
    const current = session.current;
    if (current === null) return;
    loadingProviders.value = true;
    try {
      const res = await current.client.call(agentProviders, {});
      providers.value = res.providers;
      if (
        applyDefault ||
        selectedProvider.value === null ||
        !res.providers.some((p) => p.id === selectedProvider.value && p.available)
      ) {
        selectedProvider.value = res.defaultProvider;
      }
    } catch {
      // Keep previous list if daemon is momentarily unreachable.
    } finally {
      loadingProviders.value = false;
    }
  }

  async function refreshState(): Promise<void> {
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (current === null || path === undefined) return;
    try {
      const st = await current.client.call(agentState, { notebook: path });
      notebook.setAgentState(st);
    } catch {
      // Ignore while connecting.
    }
  }

  async function loadModels(
    provider: AgentProviderId,
    options?: { readonly force?: boolean },
  ): Promise<readonly AgentModelInfo[]> {
    if (options?.force !== true) {
      const cached = modelsByProvider.value[provider];
      if (cached !== undefined) return cached;
    }
    const existing = inFlightModels.get(provider);
    if (existing !== undefined && options?.force !== true) return existing;

    const current = session.current;
    if (current === null) return [];

    loadingModels.value = true;
    const latest = (): boolean => inFlightModels.get(provider) === request;
    const request: Promise<readonly AgentModelInfo[]> = current.client
      .call(agentModels, { provider })
      .then((res) => {
        if (latest())
          modelsByProvider.value = { ...modelsByProvider.value, [provider]: res.models };
        return res.models;
      })
      .catch((): readonly AgentModelInfo[] => modelsByProvider.value[provider] ?? [])
      .finally(() => {
        if (latest()) inFlightModels.delete(provider);
        loadingModels.value = inFlightModels.size > 0;
      });
    inFlightModels.set(provider, request);
    return request;
  }

  watch(
    () => session.current,
    (cur, prev) => {
      if (prev !== undefined && cur !== prev) {
        modelsByProvider.value = {};
        inFlightModels.clear();
      }
      if (cur !== null) void refreshProviders();
    },
    { immediate: true },
  );

  watch(
    [
      () => session.current,
      () => notebook.mirror.notebook?.path,
      () => notebook.mirror.hydrations,
    ] as const,
    ([cur, path]) => {
      if (cur !== null && path !== undefined) void refreshState();
    },
    { immediate: true },
  );

  watch(selectedProvider, (next, prev) => {
    if (prev !== null && next !== prev) selectedModel.value = null;
  });

  watch(activeModelInfo, syncEffortForModel, { immediate: true });

  // React to live settings.changed updates without re-firing on initial settings hydration.
  watch(
    () =>
      [
        settings.valueOf("agent.provider"),
        settings.valueOf("agent.http.baseUrl"),
        settings.valueOf("agent.http.model"),
        settings.valueOf("agent.model"),
      ] as const,
    (
      [nextProvider, nextBaseUrl, nextHttpModel, nextModel],
      [prevProvider, prevBaseUrl, prevHttpModel, prevModel],
    ) => {
      let needsProviderRefresh = false;
      let applyDefault = false;

      if (prevProvider !== undefined && nextProvider !== prevProvider) {
        if (nextProvider === "auto" || nextProvider === null || nextProvider === undefined) {
          needsProviderRefresh = true;
          applyDefault = true;
        } else {
          const match = availableProviders.value.find((p) => p.id === nextProvider);
          if (match !== undefined) selectedProvider.value = match.id;
          else {
            needsProviderRefresh = true;
            applyDefault = true;
          }
        }
      }

      if (
        (prevBaseUrl !== undefined && nextBaseUrl !== prevBaseUrl) ||
        (prevHttpModel !== undefined && nextHttpModel !== prevHttpModel)
      ) {
        const nextCache: Partial<Record<AgentProviderId, readonly AgentModelInfo[]>> = {
          ...modelsByProvider.value,
        };
        delete nextCache.http;
        modelsByProvider.value = nextCache;
        if (panelOpen.value && selectedProvider.value === "http")
          void loadModels("http", { force: true });
        needsProviderRefresh = true;
      }

      if (prevModel !== undefined && nextModel !== prevModel) {
        modelsByProvider.value = {};
        if (panelOpen.value && selectedProvider.value !== null) {
          void loadModels(selectedProvider.value, { force: true });
        }
      }

      if (needsProviderRefresh) void refreshProviders(applyDefault);
    },
  );

  async function send(
    rawPrompt: string,
    cellOrOptions?: CellId | AgentSendOptions,
  ): Promise<boolean> {
    const prompt = rawPrompt.trim();
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (prompt === "" || current === null || path === undefined) return false;

    const opts: AgentSendOptions =
      typeof cellOrOptions === "string" ? { cell: cellOrOptions } : (cellOrOptions ?? {});
    const provider = opts.provider ?? selectedProvider.value;
    const model = opts.model !== undefined ? opts.model : selectedModel.value;
    const effort = opts.effort !== undefined ? opts.effort : selectedEffort.value;
    const access = opts.access ?? selectedAccess.value;
    const mode = opts.mode ?? selectedMode.value;
    const selection = opts.selection === undefined ? undefined : toWireSelection(opts.selection);

    sending.value = true;
    try {
      await current.client.call(agentPrompt, {
        notebook: path,
        prompt,
        ...(opts.cell === undefined ? {} : { cell: opts.cell }),
        ...(selection === undefined ? {} : { selection }),
        ...(provider === null ? {} : { provider }),
        access,
        mode,
        ...(model === null || model === "" ? {} : { model }),
        ...(effort === null || effort === "" ? {} : { effort }),
        ...(opts.mentions !== undefined && opts.mentions.length > 0
          ? { mentions: [...opts.mentions] }
          : {}),
      });
      inlineCell.value = null;
      inlineSelection.value = null;
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ui.toast({ kind: "error", title: "Agent could not start", text: msg });
      return false;
    } finally {
      sending.value = false;
    }
  }

  async function acceptTurn(runId: string): Promise<boolean> {
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (current === null || path === undefined) return false;
    try {
      await current.client.call(agentAcceptTurn, { notebook: path, runId });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ui.toast({ kind: "error", title: "Could not accept turn", text: msg });
      return false;
    }
  }

  async function revertTurn(runId: string): Promise<boolean> {
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (current === null || path === undefined) return false;
    try {
      const { kept } = await current.client.call(agentRevertTurn, { notebook: path, runId });
      if (kept.length > 0)
        ui.toast({
          kind: "info",
          title: kept.length === 1 ? "1 cell kept" : `${String(kept.length)} cells kept`,
          text: "Changed since the turn, or its earlier code held a secret.",
        });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ui.toast({ kind: "error", title: "Could not undo turn", text: msg });
      return false;
    }
  }

  async function installMcp(provider: AgentProviderId): Promise<boolean> {
    const current = session.current;
    if (current === null || installingMcp.value) return false;
    installingMcp.value = true;
    try {
      const res = await current.client.call(agentInstallMcp, { provider });
      if (res.ok) {
        await refreshProviders();
        ui.toast({ kind: "success", title: "Connected Nimbo MCP", text: res.detail });
        return true;
      }
      ui.toast({ kind: "error", title: "Could not connect Nimbo MCP", text: res.detail });
      return false;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ui.toast({ kind: "error", title: "Could not connect Nimbo MCP", text: msg });
      return false;
    } finally {
      installingMcp.value = false;
    }
  }

  async function cancel(): Promise<void> {
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (current === null || path === undefined) return;
    try {
      await current.client.call(agentCancel, { notebook: path });
    } catch {
      // Ignore cancel race.
    }
  }

  async function reset(): Promise<void> {
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (current === null || path === undefined) return;
    try {
      await current.client.call(agentReset, { notebook: path });
    } catch {
      // Ignore reset errors.
    }
  }

  function setMode(mode: AgentMode): void {
    selectedMode.value = mode;
  }

  function cycleMode(): AgentMode {
    const idx = modeOrder.indexOf(selectedMode.value);
    const next = modeOrder[(idx + 1) % modeOrder.length] ?? "agent";
    selectedMode.value = next;
    return next;
  }

  function pinSelection(selection: EditorSelection): void {
    pinnedSelection.value = selection;
    dismissedSelectionKey.value = null;
  }

  function clearPinnedSelection(): void {
    pinnedSelection.value = null;
  }

  function dismissSelection(key: string): void {
    dismissedSelectionKey.value = key;
    if (
      pinnedSelection.value !== null &&
      `${pinnedSelection.value.cell}:${String(pinnedSelection.value.from)}:${String(pinnedSelection.value.to)}` ===
        key
    ) {
      pinnedSelection.value = null;
    }
  }

  function enqueuePrompt(input: Omit<QueuedAgentPrompt, "id">): QueuedAgentPrompt | null {
    const text = input.text.trim();
    if (text === "") return null;
    const item: QueuedAgentPrompt = {
      id: `q_${String(++queueSeq)}`,
      text,
      ...(input.cell === undefined ? {} : { cell: input.cell }),
      ...(input.selection === undefined ? {} : { selection: input.selection }),
      ...(input.mentions !== undefined && input.mentions.length > 0
        ? { mentions: [...input.mentions] }
        : {}),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    };
    queuedPrompts.value = [...queuedPrompts.value, item];
    return item;
  }

  function removeQueuedPrompt(id: string): void {
    queuedPrompts.value = queuedPrompts.value.filter((item) => item.id !== id);
  }

  function shiftQueuedPrompt(): QueuedAgentPrompt | undefined {
    const [head, ...rest] = queuedPrompts.value;
    if (head === undefined) return undefined;
    queuedPrompts.value = rest;
    return head;
  }

  /** Sends `item`, taken out of the queue of the notebook at `path`; one that could not start waits there again. */
  async function sendQueued(
    item: QueuedAgentPrompt,
    start: () => Promise<boolean>,
  ): Promise<boolean> {
    const path = notebook.mirror.notebook?.path;
    const sent = await start();
    if (!sent && notebook.mirror.notebook?.path === path)
      queuedPrompts.value = [item, ...queuedPrompts.value];
    return sent;
  }

  function clearQueue(): void {
    queuedPrompts.value = [];
  }

  function dispatchQueued(item: QueuedAgentPrompt): Promise<boolean> {
    return send(item.text, {
      ...(item.cell === undefined ? {} : { cell: item.cell }),
      ...(item.selection === undefined ? {} : { selection: item.selection }),
      ...(item.mentions === undefined ? {} : { mentions: item.mentions }),
      ...(item.mode === undefined ? {} : { mode: item.mode }),
    });
  }

  function waitUntilIdle(): Promise<void> {
    if (!state.value.running) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const stop = watch(
        () => state.value.running,
        (running) => {
          if (!running) {
            stop();
            resolve();
          }
        },
        { immediate: true },
      );
    });
  }

  /** Stops the turn that runs and sends a prompt, a queued one by its id or the next one, else the one given. False when
   * it could not start: a queued one is in the queue again, the one given is its caller's to put back. */
  async function sendNow(itemOrId?: string | Omit<QueuedAgentPrompt, "id">): Promise<boolean> {
    let target: QueuedAgentPrompt | undefined;
    if (typeof itemOrId === "string") {
      target = queuedPrompts.value.find((item) => item.id === itemOrId);
      if (target === undefined) return false;
      removeQueuedPrompt(itemOrId);
    } else if (itemOrId !== undefined) {
      const text = itemOrId.text.trim();
      if (text === "") return false;
      target = {
        id: `q_${String(++queueSeq)}`,
        text,
        ...(itemOrId.cell === undefined ? {} : { cell: itemOrId.cell }),
        ...(itemOrId.selection === undefined ? {} : { selection: itemOrId.selection }),
        ...(itemOrId.mentions !== undefined && itemOrId.mentions.length > 0
          ? { mentions: [...itemOrId.mentions] }
          : {}),
        ...(itemOrId.mode === undefined ? {} : { mode: itemOrId.mode }),
      };
    } else {
      target = shiftQueuedPrompt();
      if (target === undefined) return false;
    }

    const taken = target;
    const start = (): Promise<boolean> => stopAndSend(taken);
    return itemOrId === undefined || typeof itemOrId === "string"
      ? sendQueued(taken, start)
      : start();
  }

  async function stopAndSend(target: QueuedAgentPrompt): Promise<boolean> {
    pendingImmediate = target;
    try {
      if (state.value.running) {
        await cancel();
        if (session.current !== null) {
          await waitUntilIdle();
        }
      }
      if (pendingImmediate !== target) return false;
      return await dispatchQueued(target);
    } finally {
      if (pendingImmediate === target) pendingImmediate = null;
    }
  }

  // Clear selection references automatically if the referenced cell is deleted or notebook changes.
  watch(
    () =>
      [
        notebook.mirror.notebook?.path ?? null,
        notebook.mirror.notebook?.cells.map((c) => c.id) ?? null,
      ] as const,
    ([nextPath, nextIds], [prevPath, prevIds]) => {
      if (prevPath !== null && nextPath !== prevPath) {
        ui.setEditorSelection(null);
        pinnedSelection.value = null;
        dismissedSelectionKey.value = null;
        inlineCell.value = null;
        inlineSelection.value = null;
        queuedPrompts.value = [];
        return;
      }
      if (prevIds !== null && nextIds !== null) {
        const idSet = new Set(nextIds);
        if (ui.editorSelection !== null && !idSet.has(ui.editorSelection.cell)) {
          ui.setEditorSelection(null);
        }
        if (pinnedSelection.value !== null && !idSet.has(pinnedSelection.value.cell)) {
          pinnedSelection.value = null;
        }
        if (inlineCell.value !== null && !idSet.has(inlineCell.value)) {
          inlineCell.value = null;
          inlineSelection.value = null;
        }
        if (inlineSelection.value !== null && !idSet.has(inlineSelection.value.cell)) {
          inlineSelection.value = null;
        }
      }
    },
  );

  // Auto-dispatch the next queued prompt when an active run finishes with status === "ok";
  // keep queued prompts intact on error or cancellation so nothing is lost.
  watch(
    () =>
      [
        state.value.running,
        state.value.turns.at(-1)?.id ?? null,
        state.value.turns.at(-1)?.status ?? null,
      ] as const,
    ([nextRunning, , lastStatus], [prevRunning]) => {
      if (prevRunning && !nextRunning && pendingImmediate === null) {
        if (lastStatus === "ok" && queuedPrompts.value.length > 0) {
          const next = shiftQueuedPrompt();
          if (next !== undefined) void sendQueued(next, () => dispatchQueued(next));
        }
      }
    },
  );

  function openInline(cell: CellId, selection?: EditorSelection | null): void {
    inlineCell.value = cell;
    inlineSelection.value = selection ?? null;
  }

  function closeInline(): void {
    inlineCell.value = null;
    inlineSelection.value = null;
  }

  function openPanel(): void {
    ui.openPlace({ region: "side", view: "agent" });
    focusNonce.value += 1;
  }

  function togglePanel(): void {
    const wasOpen = panelOpen.value;
    ui.togglePlace({ region: "side", view: "agent" });
    if (!wasOpen) focusNonce.value += 1;
  }

  return {
    providers,
    availableProviders,
    selectedProvider,
    selectedMode,
    setMode,
    cycleMode,
    selectedAccess,
    setAccess,
    modelsByProvider,
    selectedModel,
    selectedEffort,
    availableEfforts,
    setEffort,
    loadingProviders,
    loadingModels,
    installingMcp,
    sending,
    inlineCell,
    inlineSelection,
    pinnedSelection,
    dismissedSelectionKey,
    pinSelection,
    clearPinnedSelection,
    dismissSelection,
    queuedPrompts,
    enqueuePrompt,
    removeQueuedPrompt,
    shiftQueuedPrompt,
    clearQueue,
    sendNow,
    panelOpen,
    focusNonce,
    state,
    refreshProviders,
    refreshState,
    loadModels,
    installMcp,
    send,
    acceptTurn,
    revertTurn,
    cancel,
    reset,
    openInline,
    closeInline,
    openPanel,
    togglePanel,
  };
});
