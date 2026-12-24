// The composer's / commands: which ones match what is typed, and the one the arrow keys are on. Running one is the
// composer's own work.
import type { AgentMode } from "@jsnb/core";
import type { Ref } from "vue";
import { computed, ref, watch } from "vue";

import { useAgentStore } from "../../store/agent";
import type { AgentModels } from "./useAgentModels";
import { effortLabel } from "./useAgentModels";

export type SlashCommandIcon =
  "plan" | "ask" | "context" | "effort" | "model" | "fix" | "explain" | "run" | "new";

export type SlashAction =
  | { readonly kind: "mode"; readonly mode: AgentMode }
  | { readonly kind: "context" }
  | { readonly kind: "effort"; readonly level: string }
  | { readonly kind: "model-focus" }
  | { readonly kind: "model"; readonly modelId: string | null; readonly label: string }
  | { readonly kind: "fix" }
  | { readonly kind: "explain" }
  | { readonly kind: "run" }
  | { readonly kind: "new" };

type SlashCommand = {
  readonly key: string;
  readonly command: string;
  readonly description: string;
  readonly icon: SlashCommandIcon;
  readonly badge?: string;
  readonly active?: boolean;
  readonly searchText: string;
  readonly action: SlashAction;
};

/** What follows the slash while the draft is still a command being typed; null when it is a prompt. */
function queryOf(value: string): string | null {
  if (!value.startsWith("/") || value.includes("\n")) return null;
  const body = value.slice(1);
  const spaceAt = body.indexOf(" ");
  if (spaceAt !== -1) {
    const head = body.slice(0, spaceAt).toLowerCase();
    if (head !== "effort" && head !== "model") return null;
  }
  return body;
}

function matching(
  query: string,
  agent: ReturnType<typeof useAgentStore>,
  models: AgentModels,
): readonly SlashCommand[] {
  const spaceAt = query.indexOf(" ");
  if (spaceAt !== -1 && query.slice(0, spaceAt).toLowerCase() === "model") {
    const needle = query
      .slice(spaceAt + 1)
      .trim()
      .toLowerCase();
    const modelItems: SlashCommand[] = [
      {
        key: "model:default",
        command: "/model default",
        description: models.defaultLabel.value,
        icon: "model",
        badge: agent.selectedModel === null ? "active" : undefined,
        active: agent.selectedModel === null,
        searchText: `default ${models.defaultLabel.value}`.toLowerCase(),
        action: { kind: "model", modelId: null, label: models.defaultLabel.value },
      },
      ...models.models.value.map((m) => ({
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

  const baseItems: SlashCommand[] = [
    {
      key: "plan",
      command: "/plan",
      description: "Plan before changing anything",
      icon: "plan",
      badge: agent.selectedMode === "plan" ? "active" : undefined,
      active: agent.selectedMode === "plan",
      searchText: "plan mode readonly architect design",
      action: { kind: "mode", mode: "plan" },
    },
    {
      key: "ask",
      command: "/ask",
      description: "Ask without changing anything",
      icon: "ask",
      badge: agent.selectedMode === "ask" ? "active" : undefined,
      active: agent.selectedMode === "ask",
      searchText: "ask mode readonly question",
      action: { kind: "mode", mode: "ask" },
    },
    {
      key: "context",
      command: "/context",
      description: "Show what the agent is given",
      icon: "context",
      searchText: "context summary cells selection mentions scope",
      action: { kind: "context" },
    },
  ];
  for (const level of agent.availableEfforts) {
    const label = effortLabel(level);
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
      badge: models.currentLabel.value,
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
      searchText: "new reset fresh conversation",
      action: { kind: "new" },
    },
    {
      key: "clear",
      command: "/clear",
      description: "Clear chat history and start fresh",
      icon: "new",
      searchText: "clear reset wipe conversation",
      action: { kind: "new" },
    },
  );

  const needle = query.trim().replace(/\s+/gu, " ").toLowerCase();
  if (needle === "") return baseItems;
  return baseItems.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(needle) || item.searchText.includes(needle),
  );
}

export function useSlashCommands(draft: Readonly<Ref<string>>, models: AgentModels) {
  const agent = useAgentStore();
  const activeIndex = ref(0);
  const dismissedFor = ref<string | null>(null);

  const query = computed(() => queryOf(draft.value));
  const open = computed(() => query.value !== null && dismissedFor.value !== draft.value);
  const items = computed(() => (query.value === null ? [] : matching(query.value, agent, models)));
  const emptyText = computed(() => {
    const q = query.value?.trim().toLowerCase() ?? "";
    if ((q === "effort" || q.startsWith("effort ")) && agent.availableEfforts.length === 0) {
      return "Current model does not support effort levels.";
    }
    return "No matching commands.";
  });

  watch(draft, (value) => {
    if (dismissedFor.value !== value) dismissedFor.value = null;
  });
  watch(items, (list) => {
    if (activeIndex.value >= list.length) activeIndex.value = 0;
  });

  return {
    open,
    items,
    activeIndex,
    emptyText,
    /** Closes the menu until the draft changes. */
    dismiss: () => {
      dismissedFor.value = draft.value;
    },
    /** Back to the first command, after one ran. */
    rewind: () => {
      dismissedFor.value = null;
      activeIndex.value = 0;
    },
  };
}
