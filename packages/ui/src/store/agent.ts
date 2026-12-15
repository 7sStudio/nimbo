// Pinia store for the live in-UI notebook agent: detected providers, per-provider model lists,
// active run status, inline cell prompt, turn checkpoints, and prompt/cancel/reset actions.
import type {
  AgentMention,
  AgentModelInfo,
  AgentProviderId,
  AgentProviderInfo,
  AgentScope,
  AnyCommand,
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

import { useNotebookStore } from "./notebook.js";
import { useSettingsStore } from "./settings.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

export type AgentToolsMode = "core" | "all";

export type AgentSendOptions = {
  readonly cell?: CellId;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly mentions?: readonly AgentMention[];
  readonly provider?: AgentProviderId;
  readonly tools?: AgentToolsMode;
};

function readToolsSetting(values: Readonly<Record<string, unknown>>): AgentToolsMode {
  const raw: unknown = Reflect.get(values, "agent.tools");
  if (raw === "all") return "all";
  if (typeof raw === "object" && raw !== null && Reflect.get(raw, "value") === "all") {
    return "all";
  }
  return "core";
}

export const useAgentStore = defineStore("agent", () => {
  const session = useSessionStore();
  const notebook = useNotebookStore();
  const settings = useSettingsStore();
  const ui = useUiStore();

  const providers = ref<readonly AgentProviderInfo[]>([]);
  const selectedProvider = ref<AgentProviderId | null>(null);
  const selectedScope = ref<AgentScope>("notebook");
  const modelsByProvider = ref<Partial<Record<AgentProviderId, readonly AgentModelInfo[]>>>({});
  const selectedModel = ref<string | null>(null);
  const selectedEffort = ref<string | null>(null);
  const effortByModel = new Map<string, string>();
  const loadingProviders = ref(false);
  const loadingModels = ref(false);
  const installingMcp = ref(false);
  const sending = ref(false);
  const inlineCell = ref<CellId | null>(null);
  const focusNonce = ref(0);
  const panelOpen = computed(() => ui.layout.side.open && ui.layout.side.view === "agent");

  const state = computed(() => notebook.mirror.agent);
  const availableProviders = computed(() => providers.value.filter((p) => p.available));
  const selectedTools = computed<AgentToolsMode>(() => readToolsSetting(settings.values));

  async function setTools(mode: AgentToolsMode): Promise<void> {
    const prev = settings.values["agent.tools"];
    settings.values = {
      ...settings.values,
      "agent.tools": {
        ...prev,
        value: mode,
        source: "user",
        user: mode,
      },
    };
    const current = session.current;
    if (current === null) return;
    try {
      const setCommand: AnyCommand = settingsSet;
      await current.client.call(setCommand, {
        key: "agent.tools",
        value: mode,
        scope: "user",
      });
    } catch {
      if (prev === undefined) {
        const next = { ...settings.values };
        Reflect.deleteProperty(next, "agent.tools");
        settings.values = next;
      } else {
        settings.values = { ...settings.values, "agent.tools": prev };
      }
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
      selectedScope.value = res.defaultScope;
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
    if (existing !== undefined) return existing;

    const current = session.current;
    if (current === null) return [];

    loadingModels.value = true;
    const request = current.client
      .call(agentModels, { provider })
      .then((res) => {
        modelsByProvider.value = { ...modelsByProvider.value, [provider]: res.models };
        return res.models;
      })
      .catch((): readonly AgentModelInfo[] => modelsByProvider.value[provider] ?? [])
      .finally(() => {
        inFlightModels.delete(provider);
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
        settings.valueOf("agent.scope"),
        settings.valueOf("agent.http.baseUrl"),
        settings.valueOf("agent.http.model"),
        settings.valueOf("agent.model"),
      ] as const,
    (
      [nextProvider, nextScope, nextBaseUrl, nextHttpModel, nextModel],
      [prevProvider, prevScope, prevBaseUrl, prevHttpModel, prevModel],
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
        prevScope !== undefined &&
        nextScope !== prevScope &&
        (nextScope === "notebook" || nextScope === "workspace")
      ) {
        selectedScope.value = nextScope;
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
    const tools = opts.tools ?? selectedTools.value;
    const toolParam: { readonly tools: AgentToolsMode } = { tools };

    sending.value = true;
    try {
      await current.client.call(agentPrompt, {
        notebook: path,
        prompt,
        ...(opts.cell === undefined ? {} : { cell: opts.cell }),
        ...(provider === null ? {} : { provider }),
        scope: selectedScope.value,
        ...toolParam,
        ...(model === null || model === "" ? {} : { model }),
        ...(effort === null || effort === "" ? {} : { effort }),
        ...(opts.mentions !== undefined && opts.mentions.length > 0
          ? { mentions: [...opts.mentions] }
          : {}),
      });
      inlineCell.value = null;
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
      await current.client.call(agentRevertTurn, { notebook: path, runId });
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

  function openInline(cell: CellId): void {
    inlineCell.value = cell;
  }

  function closeInline(): void {
    inlineCell.value = null;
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
    selectedScope,
    selectedTools,
    setTools,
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
