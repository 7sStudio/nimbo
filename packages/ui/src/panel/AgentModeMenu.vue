<!-- AgentModeMenu: what the agent does (Agent, Plan, Ask) and how far it may go (Notebook, Workspace, Full Auto), one short menu under a quiet word in the composer. -->
<script setup lang="ts">
import type { AgentAccess, AgentMode } from "@jsnb/core";
import {
  Check,
  ChevronDown,
  ClipboardList,
  FolderOpen,
  LoaderCircle,
  MessageCircleQuestion,
  Notebook,
  Plug,
  Sparkles,
  Zap,
} from "@lucide/vue";
import { DropdownMenuRadioGroup, DropdownMenuTrigger } from "reka-ui";
import { computed } from "vue";

import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";
import DropdownMenuItem from "../primitives/dropdown-menu/DropdownMenuItem.vue";
import DropdownMenuLabel from "../primitives/dropdown-menu/DropdownMenuLabel.vue";
import DropdownMenuRadioItem from "../primitives/dropdown-menu/DropdownMenuRadioItem.vue";
import DropdownMenuSeparator from "../primitives/dropdown-menu/DropdownMenuSeparator.vue";
import DropdownMenuShortcut from "../primitives/dropdown-menu/DropdownMenuShortcut.vue";
import { composerTrigger } from "./rows";

const props = defineProps<{
  mode: AgentMode;
  access: AgentAccess;
  /** The agent reaches the notebook through its shell: it cannot be kept to the notebook's tools. */
  needsShell?: boolean;
  canConnect?: boolean;
  connecting?: boolean;
}>();
const emit = defineEmits<{
  "update:mode": [mode: AgentMode];
  "update:access": [access: AgentAccess];
  connect: [];
}>();

const modes = [
  { id: "agent", label: "Agent", icon: Sparkles },
  { id: "plan", label: "Plan", icon: ClipboardList },
  { id: "ask", label: "Ask", icon: MessageCircleQuestion },
] as const;
const accesses = [
  { id: "notebook", label: "Notebook", hint: "cells", icon: Notebook },
  { id: "workspace", label: "Workspace", hint: "cells, files", icon: FolderOpen },
  { id: "full", label: "Full Auto", hint: "everything", icon: Zap },
] as const;

const hint = "ui:ps-6 ui:text-tiny ui:tracking-normal";
const full = computed(() => props.access === "full");
/** An agent that needs its shell has at least the workspace. */
const shownAccess = computed(() =>
  props.needsShell && props.access === "notebook" ? "workspace" : props.access,
);
const active = computed(() => modes.find((each) => each.id === props.mode) ?? modes[0]);

const pickMode = (value: unknown) => {
  const found = modes.find((each) => each.id === value);
  if (found !== undefined) emit("update:mode", found.id);
};
const pickAccess = (value: unknown) => {
  const found = accesses.find((each) => each.id === value);
  if (found !== undefined) emit("update:access", found.id);
};
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        data-part="agent-mode-trigger"
        :data-mode="props.mode"
        :data-access="shownAccess"
        :aria-label="`Mode: ${active.label}${full ? ', Full Auto' : ''}`"
        :class="[composerTrigger, full ? 'ui:text-warn-text' : '']"
      >
        <component
          :is="full ? Zap : active.icon"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <span>{{ active.label }}</span>
        <ChevronDown
          class="ui:shrink-0 ui:opacity-60 ui:block-2.5 ui:inline-2.5"
          aria-hidden="true"
        />
      </button>
    </DropdownMenuTrigger>

    <DropdownMenuContent
      side="top"
      align="start"
      data-overlay="menu"
      data-part="agent-mode-popover"
      class="ui:min-inline-52"
    >
      <DropdownMenuRadioGroup :model-value="props.mode" @update:model-value="pickMode">
        <DropdownMenuRadioItem
          v-for="each in modes"
          :key="each.id"
          :value="each.id"
          :data-part="`agent-mode-${each.id}`"
        >
          <template #indicator-icon>
            <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <component
            :is="each.icon"
            class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
            aria-hidden="true"
          />
          {{ each.label }}
          <DropdownMenuShortcut v-if="each.id !== 'agent' && !full" :class="hint"
            >read-only</DropdownMenuShortcut
          >
          <DropdownMenuShortcut v-else-if="each.id === 'agent'" :class="hint"
            >Shift Tab</DropdownMenuShortcut
          >
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>

      <DropdownMenuSeparator />
      <DropdownMenuLabel class="ui:py-1 ui:text-tiny ui:font-medium ui:text-muted">
        Access
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup :model-value="shownAccess" @update:model-value="pickAccess">
        <DropdownMenuRadioItem
          v-for="each in accesses"
          :key="each.id"
          :value="each.id"
          :disabled="each.id === 'notebook' && props.needsShell === true"
          :data-part="`agent-access-${each.id}`"
        >
          <template #indicator-icon>
            <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <component
            :is="each.icon"
            :class="[
              'ui:shrink-0 ui:block-3.5 ui:inline-3.5',
              each.id === 'full' ? 'ui:text-warn' : 'ui:text-muted',
            ]"
            aria-hidden="true"
          />
          {{ each.label }}
          <DropdownMenuShortcut :class="hint">{{
            each.id === "notebook" && props.needsShell === true ? "needs MCP" : each.hint
          }}</DropdownMenuShortcut>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuItem
        v-if="props.canConnect"
        data-part="agent-install-mcp"
        :disabled="props.connecting"
        class="ui:ps-8"
        @select="emit('connect')"
      >
        <LoaderCircle
          v-if="props.connecting"
          class="ui:shrink-0 ui:block-3.5 ui:inline-3.5 ui:motion-safe:animate-spin"
          aria-hidden="true"
        />
        <Plug
          v-else
          class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
          aria-hidden="true"
        />
        Connect Nimbo MCP
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
