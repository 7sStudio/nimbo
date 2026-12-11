// Pinia store for the live in-UI notebook agent: detected providers, active run status, inline cell prompt,
// and prompt/cancel/reset actions backed by the daemon's agent.* commands.
import type { AgentProviderId, AgentProviderInfo, AgentScope, CellId } from "@jsnb/core";
import { agentCancel, agentPrompt, agentProviders, agentReset, agentState } from "@jsnb/core";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import { useNotebookStore } from "./notebook.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

export const useAgentStore = defineStore("agent", () => {
  const session = useSessionStore();
  const notebook = useNotebookStore();
  const ui = useUiStore();

  const providers = ref<readonly AgentProviderInfo[]>([]);
  const selectedProvider = ref<AgentProviderId | null>(null);
  const selectedScope = ref<AgentScope>("notebook");
  const loadingProviders = ref(false);
  const sending = ref(false);
  const inlineCell = ref<CellId | null>(null);
  const composerOpen = ref(false);
  const focusNonce = ref(0);
  const lastError = ref<string | null>(null);

  const state = computed(() => notebook.mirror.agent);
  const availableProviders = computed(() => providers.value.filter((p) => p.available));

  async function refreshProviders(): Promise<void> {
    const current = session.current;
    if (current === null) return;
    loadingProviders.value = true;
    try {
      const res = await current.client.call(agentProviders, {});
      providers.value = res.providers;
      if (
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

  watch(
    () => session.current,
    (cur) => {
      if (cur !== null) void refreshProviders();
    },
    { immediate: true },
  );

  watch(
    [() => session.current, () => notebook.mirror.notebook?.path] as const,
    ([cur, path]) => {
      if (cur !== null && path !== undefined) void refreshState();
    },
    { immediate: true },
  );

  async function send(rawPrompt: string, cell?: CellId): Promise<boolean> {
    const prompt = rawPrompt.trim();
    const current = session.current;
    const path = notebook.mirror.notebook?.path;
    if (prompt === "" || current === null || path === undefined) return false;
    sending.value = true;
    lastError.value = null;
    try {
      await current.client.call(agentPrompt, {
        notebook: path,
        prompt,
        ...(cell === undefined ? {} : { cell }),
        ...(selectedProvider.value === null ? {} : { provider: selectedProvider.value }),
        scope: selectedScope.value,
      });
      inlineCell.value = null;
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      lastError.value = msg;
      ui.toast({ kind: "error", title: "Agent could not start", text: msg });
      return false;
    } finally {
      sending.value = false;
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
      lastError.value = null;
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

  function openComposer(): void {
    composerOpen.value = true;
    focusNonce.value += 1;
  }

  function closeComposer(): void {
    composerOpen.value = false;
  }

  function toggleComposer(): void {
    if (composerOpen.value) {
      composerOpen.value = false;
    } else {
      openComposer();
    }
  }

  function focusComposer(): void {
    openComposer();
  }

  return {
    providers,
    availableProviders,
    selectedProvider,
    selectedScope,
    loadingProviders,
    sending,
    inlineCell,
    composerOpen,
    focusNonce,
    lastError,
    state,
    refreshProviders,
    refreshState,
    send,
    cancel,
    reset,
    openInline,
    closeInline,
    openComposer,
    closeComposer,
    toggleComposer,
    focusComposer,
  };
});
