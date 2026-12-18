<!-- AgentModeMenu: unified Reka UI dropdown popover for Agent Mode (Agent / Plan / Ask), Scope (Notebook / Workspace), and Tool Access (Safe / Full). -->
<script setup lang="ts">
import type { AgentMode, AgentScope, AgentToolMode } from "@jsnb/core";
import {
  Check,
  ChevronDown,
  ClipboardList,
  LoaderCircle,
  MessageCircleQuestion,
  Plug,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "@lucide/vue";
import { DropdownMenuRadioGroup, DropdownMenuTrigger } from "reka-ui";
import { computed } from "vue";

import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";
import DropdownMenuLabel from "../primitives/dropdown-menu/DropdownMenuLabel.vue";
import DropdownMenuRadioItem from "../primitives/dropdown-menu/DropdownMenuRadioItem.vue";
import DropdownMenuSeparator from "../primitives/dropdown-menu/DropdownMenuSeparator.vue";
import DropdownMenuShortcut from "../primitives/dropdown-menu/DropdownMenuShortcut.vue";

const props = withDefaults(
  defineProps<{
    mode: AgentMode;
    scope: AgentScope;
    tools: AgentToolMode;
    mcpConnected?: boolean;
    isCliFallback?: boolean;
    canAutoInstallMcp?: boolean;
    installingMcp?: boolean;
    disabled?: boolean;
  }>(),
  {
    mcpConnected: false,
    isCliFallback: false,
    canAutoInstallMcp: false,
    installingMcp: false,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:mode": [mode: AgentMode];
  "update:scope": [scope: AgentScope];
  "update:tools": [tools: AgentToolMode];
  installMcp: [];
}>();

const isElevated = computed(
  () =>
    props.mode === "agent" &&
    (props.tools === "all" || props.scope === "workspace" || props.isCliFallback),
);

const isReadOnlyMode = computed(() => props.mode === "plan" || props.mode === "ask");

const triggerLabel = computed(() => {
  if (props.mode === "plan") return "Plan · Read-only";
  if (props.mode === "ask") return "Ask · Read-only";
  const scopeWord =
    props.scope === "workspace" ? "Workspace" : props.isCliFallback ? "CLI" : "Notebook";
  const toolsWord = props.tools === "all" ? "Full" : "Safe";
  return `Agent · ${scopeWord} · ${toolsWord}`;
});

const triggerClasses = computed(() => [
  "ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:px-1.5 ui:py-0.5 ui:text-tiny ui:font-medium ui:max-inline-full ui:min-inline-0 ui:motion-safe:transition-colors ui:disabled:cursor-default ui:disabled:opacity-50",
  isElevated.value
    ? "ui:border-warn/40 ui:bg-warn-soft ui:text-warn-text ui:hover:border-warn"
    : isReadOnlyMode.value
      ? "ui:border-client/40 ui:bg-client-soft ui:text-client-text ui:hover:border-client"
      : "ui:border-border ui:bg-ground ui:text-fg-2 ui:hover:border-border-2 ui:hover:text-fg",
]);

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
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        data-part="agent-mode-trigger"
        :data-mode="props.mode"
        :data-scope="props.scope"
        :data-tools="props.tools"
        :data-mcp="props.mcpConnected ? 'true' : 'false'"
        :disabled="props.disabled"
        aria-label="Agent mode, scope, and tool access"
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
      class="ui:inline-[18rem]"
    >
      <DropdownMenuLabel class="ui:flex ui:items-center ui:py-1 ui:text-tiny ui:text-muted">
        <span>Mode</span>
        <DropdownMenuShortcut class="ui:font-mono ui:text-kbd ui:tracking-normal">
          Shift Tab
        </DropdownMenuShortcut>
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

      <DropdownMenuSeparator />

      <DropdownMenuLabel class="ui:py-1 ui:text-tiny ui:text-muted">Scope</DropdownMenuLabel>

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

      <DropdownMenuLabel class="ui:py-1 ui:text-tiny ui:text-muted">Tool access</DropdownMenuLabel>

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
