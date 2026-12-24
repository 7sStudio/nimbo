// The selected provider's models as the composer names them: the list, what "Default" stands for, and the current one.
import type { AgentModelInfo } from "@jsnb/core";
import type { ComputedRef } from "vue";
import { computed, watch } from "vue";

import { useAgentStore } from "../../store/agent";
import { useSettingsStore } from "../../store/settings";

export type AgentModels = {
  readonly models: ComputedRef<readonly AgentModelInfo[]>;
  readonly defaultLabel: ComputedRef<string>;
  readonly currentLabel: ComputedRef<string>;
};

export function effortLabel(level: string): string {
  if (level === "") return "";
  if (level.toLowerCase() === "xhigh") return "XHigh";
  return `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;
}

/** Loads the provider's models whenever another provider is selected. */
export function useAgentModels(): AgentModels {
  const agent = useAgentStore();
  const settings = useSettingsStore();

  watch(
    () => agent.selectedProvider,
    (provider) => {
      if (provider !== null) void agent.loadModels(provider);
    },
    { immediate: true },
  );

  const models = computed(() =>
    agent.selectedProvider === null ? [] : (agent.modelsByProvider[agent.selectedProvider] ?? []),
  );
  const defaultLabel = computed(() => {
    const configured = settings.valueOf("agent.model");
    if (typeof configured === "string" && configured.trim() !== "")
      return `Default (${configured.trim()})`;
    if (agent.loadingModels && models.value.length === 0) return "Default (loading…)";
    return "Default";
  });
  const currentLabel = computed(() => {
    if (agent.selectedModel === null) return "Default";
    return models.value.find((m) => m.id === agent.selectedModel)?.label ?? agent.selectedModel;
  });
  return { models, defaultLabel, currentLabel };
}
