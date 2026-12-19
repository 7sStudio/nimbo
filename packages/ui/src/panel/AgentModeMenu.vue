<!-- AgentModeMenu: single unified 2-level Reka UI popover for Agent Mode, Provider/Model/Effort, Scope, and Tool Access — replaces multi-select footer clutter with one clean trigger pill. -->
<script setup lang="ts">
import type { AgentMode, AgentProviderId, AgentScope, AgentToolMode } from "@jsnb/core";
import {
  Check,
  ChevronDown,
  ClipboardList,
  Cpu,
  Gauge,
  LoaderCircle,
  MessageCircleQuestion,
  Plug,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "@lucide/vue";
import { DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuTrigger } from "reka-ui";
import { computed, ref } from "vue";

import ProviderIcon from "./ProviderIcon.vue";
import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";
import DropdownMenuLabel from "../primitives/dropdown-menu/DropdownMenuLabel.vue";
import DropdownMenuRadioItem from "../primitives/dropdown-menu/DropdownMenuRadioItem.vue";
import DropdownMenuSeparator from "../primitives/dropdown-menu/DropdownMenuSeparator.vue";
import DropdownMenuShortcut from "../primitives/dropdown-menu/DropdownMenuShortcut.vue";
import DropdownMenuSub from "../primitives/dropdown-menu/DropdownMenuSub.vue";
import DropdownMenuSubContent from "../primitives/dropdown-menu/DropdownMenuSubContent.vue";
import DropdownMenuSubTrigger from "../primitives/dropdown-menu/DropdownMenuSubTrigger.vue";
import { overlayHost } from "../primitives/overlay";

type AgentMenuProvider = {
  readonly id: AgentProviderId;
  readonly name: string;
  readonly kind: "cli" | "http";
  readonly mcpConfigured?: boolean;
};

type AgentMenuModel = {
  readonly id: string;
  readonly label: string;
};

const props = withDefaults(
  defineProps<{
    mode: AgentMode;
    scope: AgentScope;
    tools: AgentToolMode;
    providers?: readonly AgentMenuProvider[];
    provider?: AgentProviderId | null;
    models?: readonly AgentMenuModel[];
    model?: string | null;
    defaultModelLabel?: string;
    efforts?: readonly string[];
    effort?: string | null;
    formatEffort?: (level: string) => string;
    mcpConnected?: boolean;
    isCliFallback?: boolean;
    canAutoInstallMcp?: boolean;
    installingMcp?: boolean;
    running?: boolean;
    disabled?: boolean;
  }>(),
  {
    providers: () => [],
    provider: null,
    models: () => [],
    model: null,
    defaultModelLabel: "Default",
    efforts: () => [],
    effort: null,
    formatEffort: (level: string) =>
      level.length > 0 ? `${level.charAt(0).toUpperCase()}${level.slice(1)}` : level,
    mcpConnected: false,
    isCliFallback: false,
    canAutoInstallMcp: false,
    installingMcp: false,
    running: false,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:mode": [mode: AgentMode];
  "update:scope": [scope: AgentScope];
  "update:tools": [tools: AgentToolMode];
  "update:provider": [provider: AgentProviderId];
  "update:model": [model: string | null];
  "update:effort": [effort: string | null];
  installMcp: [];
}>();

const open = ref(false);
const triggerEl = ref<HTMLButtonElement | null>(null);

defineExpose({
  openMenu: () => {
    open.value = true;
  },
  focusTrigger: () => {
    triggerEl.value?.focus();
  },
});

const isElevated = computed(
  () =>
    props.mode === "agent" &&
    (props.tools === "all" || props.scope === "workspace" || props.isCliFallback),
);

const isReadOnlyMode = computed(() => props.mode === "plan" || props.mode === "ask");

const activeProvider = computed(() => props.providers.find((p) => p.id === props.provider) ?? null);

const activeModelLabel = computed(() => {
  if (props.model === null || props.model === "") return props.defaultModelLabel;
  return props.models.find((m) => m.id === props.model)?.label ?? props.model;
});

const activeEffortLabel = computed(() => {
  if (props.effort === null || props.effort === "") return "";
  return props.formatEffort(props.effort);
});

const triggerLabel = computed(() => {
  const modeWord = props.mode === "plan" ? "Plan" : props.mode === "ask" ? "Ask" : "Agent";
  const engineParts: string[] = [];
  if (activeProvider.value !== null) engineParts.push(activeProvider.value.name);
  if (props.model !== null && props.model !== "") engineParts.push(activeModelLabel.value);
  else if (props.mode !== "agent") engineParts.push("Read-only");
  else if (engineParts.length === 0) {
    const scopeWord =
      props.scope === "workspace" ? "Workspace" : props.isCliFallback ? "CLI" : "Notebook";
    const toolsWord = props.tools === "all" ? "Full" : "Safe";
    return `Agent · ${scopeWord} · ${toolsWord}`;
  }
  const suffix =
    props.mode === "agent" && (props.scope === "workspace" || props.tools === "all")
      ? props.tools === "all"
        ? "Full"
        : "Workspace"
      : null;
  return [modeWord, ...engineParts, ...(suffix !== null ? [suffix] : [])].join(" · ");
});

const triggerClasses = computed(() => [
  "ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:px-1.5 ui:py-0.5 ui:text-tiny ui:font-medium ui:max-inline-full ui:min-inline-0 ui:motion-safe:transition-colors ui:disabled:cursor-default ui:disabled:opacity-50",
  isElevated.value
    ? "ui:border-warn/40 ui:bg-warn-soft ui:text-warn-text ui:hover:border-warn"
    : isReadOnlyMode.value
      ? "ui:border-client/40 ui:bg-client-soft ui:text-client-text ui:hover:border-client"
      : "ui:border-border ui:bg-ground ui:text-fg-2 ui:hover:border-border-2 ui:hover:text-fg",
]);

function providerSubtitle(p: AgentMenuProvider): string {
  if (p.kind === "http") return "HTTP API endpoint";
  return p.mcpConfigured === true ? "Local CLI · Nimbo MCP connected" : "Local CLI";
}

function onModeUpdate(value: unknown): void {
  if (value === "agent" || value === "plan" || value === "ask") {
    emit("update:mode", value);
  }
}

function onScopeUpdate(value: unknown): void {
  if (value === "notebook" || value === "workspace") {
    emit("update:scope", value);
  }
}

function onToolsUpdate(value: unknown): void {
  if (value === "core" || value === "all") {
    emit("update:tools", value);
  }
}

function onProviderUpdate(value: unknown): void {
  const match = props.providers.find((p) => p.id === value);
  if (match !== undefined) emit("update:provider", match.id);
}

function onModelUpdate(value: unknown): void {
  if (typeof value !== "string") return;
  emit("update:model", value === "" ? null : value);
}

function onEffortUpdate(value: unknown): void {
  if (typeof value !== "string") return;
  emit("update:effort", value === "" ? null : value);
}
</script>

<template>
  <DropdownMenu v-model:open="open">
    <DropdownMenuTrigger as-child>
      <button
        ref="triggerEl"
        type="button"
        data-part="agent-mode-trigger"
        :data-mode="props.mode"
        :data-scope="props.scope"
        :data-tools="props.tools"
        :data-provider="props.provider ?? undefined"
        :data-model="props.model ?? ''"
        :data-effort="props.effort ?? undefined"
        :data-mcp="props.mcpConnected ? 'true' : 'false'"
        :disabled="props.disabled"
        aria-label="Agent mode, provider, model, scope, and tool access"
        :class="triggerClasses"
      >
        <ClipboardList
          v-if="props.mode === 'plan'"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <MessageCircleQuestion
          v-else-if="props.mode === 'ask'"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <ProviderIcon
          v-else-if="props.provider !== null"
          :provider="props.provider"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
        />
        <Sparkles v-else class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
        <span class="ui:truncate">{{ triggerLabel }}</span>
        <ChevronDown class="ui:shrink-0 ui:opacity-70 ui:block-3 ui:inline-3" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>

    <DropdownMenuContent
      side="top"
      align="start"
      data-overlay="menu"
      data-part="agent-mode-popover"
      class="ui:inline-[19rem]"
    >
      <DropdownMenuLabel class="ui:flex ui:flex-col ui:gap-0.5 ui:py-1">
        <span class="ui:flex ui:items-center ui:text-tiny ui:font-medium ui:text-fg-2">
          <span>Mode</span>
          <DropdownMenuShortcut class="ui:font-mono ui:text-kbd ui:tracking-normal">
            Shift Tab
          </DropdownMenuShortcut>
        </span>
        <span class="ui:text-tiny ui:font-normal ui:text-muted">
          How the agent acts on this notebook
        </span>
      </DropdownMenuLabel>

      <DropdownMenuRadioGroup :model-value="props.mode" @update:model-value="onModeUpdate">
        <DropdownMenuRadioItem
          value="agent"
          data-part="agent-mode-agent"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <Sparkles
                class="ui:shrink-0 ui:text-agent ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Agent
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Edit, run, and verify notebook cells
            </span>
          </span>
        </DropdownMenuRadioItem>

        <DropdownMenuRadioItem
          value="plan"
          data-part="agent-mode-plan"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <ClipboardList
                class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Plan
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Research and draft a step-by-step plan (read-only)
            </span>
          </span>
        </DropdownMenuRadioItem>

        <DropdownMenuRadioItem
          value="ask"
          data-part="agent-mode-ask"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <MessageCircleQuestion
                class="ui:shrink-0 ui:text-client ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Ask
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Answer questions without modifying cells (read-only)
            </span>
          </span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>

      <template v-if="props.providers.length > 0">
        <DropdownMenuSeparator />

        <DropdownMenuLabel class="ui:flex ui:flex-col ui:gap-0.5 ui:py-1">
          <span class="ui:text-tiny ui:font-medium ui:text-fg-2">Engine &amp; model</span>
          <span class="ui:text-tiny ui:font-normal ui:text-muted">
            CLI or API provider, model, and reasoning depth
          </span>
        </DropdownMenuLabel>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            data-part="agent-provider-subtrigger"
            :disabled="props.running"
            class="ui:text-ui"
          >
            <ProviderIcon
              v-if="props.provider !== null"
              :provider="props.provider"
              class="ui:shrink-0 ui:text-fg-2 ui:block-3.5 ui:inline-3.5"
            />
            <span class="ui:font-medium ui:text-fg">Provider</span>
            <span class="ui:ms-auto ui:truncate ui:text-tiny ui:text-muted ui:max-inline-32">
              {{ activeProvider?.name ?? "None" }}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal :to="overlayHost">
            <DropdownMenuSubContent
              data-overlay="menu"
              data-part="agent-provider-submenu"
              class="ui:inline-[15rem]"
            >
              <DropdownMenuRadioGroup
                :model-value="props.provider ?? ''"
                @update:model-value="onProviderUpdate"
              >
                <DropdownMenuRadioItem
                  v-for="p in props.providers"
                  :key="p.id"
                  :value="p.id"
                  :data-part="`agent-provider-option-${p.id}`"
                  class="ui:items-start"
                  @select.prevent
                >
                  <template #indicator-icon>
                    <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                  </template>
                  <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
                    <span
                      class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg"
                    >
                      <ProviderIcon
                        :provider="p.id"
                        class="ui:shrink-0 ui:text-fg-2 ui:block-3 ui:inline-3"
                      />
                      {{ p.name }}
                    </span>
                    <span class="ui:text-tiny ui:leading-snug ui:text-muted">
                      {{ providerSubtitle(p) }}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            data-part="agent-model-subtrigger"
            :disabled="props.running"
            class="ui:text-ui"
          >
            <Cpu class="ui:shrink-0 ui:text-fg-2 ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            <span class="ui:font-medium ui:text-fg">Model</span>
            <span class="ui:ms-auto ui:truncate ui:text-tiny ui:text-muted ui:max-inline-32">
              {{ activeModelLabel }}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal :to="overlayHost">
            <DropdownMenuSubContent
              data-overlay="menu"
              data-part="agent-model-submenu"
              class="ui:overflow-y-auto ui:inline-[15rem] ui:max-block-64"
            >
              <DropdownMenuRadioGroup
                :model-value="props.model ?? ''"
                @update:model-value="onModelUpdate"
              >
                <DropdownMenuRadioItem
                  value=""
                  data-part="agent-model-option-default"
                  @select.prevent
                >
                  <template #indicator-icon>
                    <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                  </template>
                  <span class="ui:truncate">{{ props.defaultModelLabel }}</span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  v-for="m in props.models"
                  :key="m.id"
                  :value="m.id"
                  :data-part="`agent-model-option-${m.id}`"
                  @select.prevent
                >
                  <template #indicator-icon>
                    <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                  </template>
                  <span class="ui:truncate">{{ m.label }}</span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>

        <DropdownMenuSub v-if="props.efforts.length > 0">
          <DropdownMenuSubTrigger
            data-part="agent-effort-subtrigger"
            :disabled="props.running"
            class="ui:text-ui"
          >
            <Gauge class="ui:shrink-0 ui:text-fg-2 ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            <span class="ui:font-medium ui:text-fg">Effort</span>
            <span class="ui:ms-auto ui:truncate ui:text-tiny ui:text-muted ui:max-inline-32">
              {{ activeEffortLabel }}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal :to="overlayHost">
            <DropdownMenuSubContent
              data-overlay="menu"
              data-part="agent-effort-submenu"
              class="ui:inline-[12rem]"
            >
              <DropdownMenuRadioGroup
                :model-value="props.effort ?? ''"
                @update:model-value="onEffortUpdate"
              >
                <DropdownMenuRadioItem
                  v-for="level in props.efforts"
                  :key="level"
                  :value="level"
                  :data-part="`agent-effort-option-${level}`"
                  @select.prevent
                >
                  <template #indicator-icon>
                    <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                  </template>
                  <span>{{ props.formatEffort(level) }}</span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </template>

      <DropdownMenuSeparator />

      <DropdownMenuLabel class="ui:flex ui:flex-col ui:gap-0.5 ui:py-1">
        <span class="ui:text-tiny ui:font-medium ui:text-fg-2">Scope</span>
        <span class="ui:text-tiny ui:font-normal ui:text-muted">
          Where the agent may read files or run commands
        </span>
      </DropdownMenuLabel>

      <DropdownMenuRadioGroup :model-value="props.scope" @update:model-value="onScopeUpdate">
        <DropdownMenuRadioItem
          value="notebook"
          data-part="agent-scope-notebook"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <ShieldCheck
                class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Notebook only
              <span
                v-if="props.mcpConnected"
                data-part="agent-scope-mcp-badge"
                class="ui:rounded-control ui:bg-ok-soft ui:px-1 ui:font-mono ui:text-kbd ui:text-ok-text"
              >
                MCP
              </span>
              <span
                v-else-if="props.isCliFallback"
                data-part="agent-scope-cli-badge"
                class="ui:rounded-control ui:bg-warn-soft ui:px-1 ui:font-mono ui:text-kbd ui:text-warn-text"
              >
                CLI
              </span>
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Focus on this notebook and its dependencies
            </span>
          </span>
        </DropdownMenuRadioItem>

        <DropdownMenuRadioItem
          value="workspace"
          data-part="agent-scope-workspace"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <Terminal
                class="ui:shrink-0 ui:text-warn ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Workspace
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Allow workspace file edits and shell commands
            </span>
          </span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>

      <div v-if="props.canAutoInstallMcp" class="ui:px-2 ui:py-1">
        <button
          type="button"
          data-part="agent-install-mcp"
          :disabled="props.installingMcp"
          class="ui:inline-flex ui:w-full ui:cursor-pointer ui:items-center ui:justify-center ui:gap-1 ui:rounded-control ui:border ui:border-agent/40 ui:bg-agent-soft ui:px-2 ui:py-1 ui:text-tiny ui:font-medium ui:text-fg ui:hover:border-agent ui:disabled:cursor-default ui:disabled:opacity-50"
          @click="emit('installMcp')"
        >
          <LoaderCircle
            v-if="props.installingMcp"
            class="ui:text-agent ui:block-3 ui:inline-3 ui:motion-safe:animate-spin"
            aria-hidden="true"
          />
          <Plug v-else class="ui:text-agent ui:block-3 ui:inline-3" aria-hidden="true" />
          {{ props.installingMcp ? "Connecting MCP…" : "Connect Nimbo MCP" }}
        </button>
      </div>

      <DropdownMenuSeparator />

      <DropdownMenuLabel class="ui:flex ui:flex-col ui:gap-0.5 ui:py-1">
        <span class="ui:text-tiny ui:font-medium ui:text-fg-2">Tool access</span>
        <span class="ui:text-tiny ui:font-normal ui:text-muted">
          Which notebook commands the agent can invoke
        </span>
      </DropdownMenuLabel>

      <DropdownMenuRadioGroup :model-value="props.tools" @update:model-value="onToolsUpdate">
        <DropdownMenuRadioItem
          value="core"
          data-part="agent-tools-core"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <Shield class="ui:shrink-0 ui:text-ok ui:block-3 ui:inline-3" aria-hidden="true" />
              Safe tools
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Curated notebook tools; blocks delete &amp; secret writes
            </span>
          </span>
        </DropdownMenuRadioItem>

        <DropdownMenuRadioItem
          value="all"
          data-part="agent-tools-all"
          class="ui:items-start"
          @select.prevent
        >
          <template #indicator-icon>
            <Check class="ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:font-medium ui:text-fg">
              <ShieldAlert
                class="ui:shrink-0 ui:text-warn ui:block-3 ui:inline-3"
                aria-hidden="true"
              />
              Full tools
            </span>
            <span class="ui:text-tiny ui:leading-snug ui:text-muted">
              Unrestricted registry including delete &amp; secret writes
            </span>
          </span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
