<!-- NodeInstall: Install Node…, a quick pick: the version typed when it is one (22, 22.3, 22.3.0), then the Current line's and the LTS lines' newest releases from the Node distribution's index, the ones installed already and the ones too old for the kernels dimmed. Choosing one installs it with the machine's version manager; the installing banner shows its progress and its Cancel. -->
<script setup lang="ts">
import { isNodeInstallVersion } from "@jsnb/core";
import { Download } from "@lucide/vue";
import { ListboxItem } from "reka-ui";
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from "vue";

import Command from "../primitives/command/Command.vue";
import CommandEmpty from "../primitives/command/CommandEmpty.vue";
import CommandGroup from "../primitives/command/CommandGroup.vue";
import CommandInput from "../primitives/command/CommandInput.vue";
import CommandItem from "../primitives/command/CommandItem.vue";
import CommandList from "../primitives/command/CommandList.vue";
import { focusField } from "../primitives/command/typeAhead";
import Dialog from "../primitives/dialog/Dialog.vue";
import DialogContent from "../primitives/dialog/DialogContent.vue";
import DialogDescription from "../primitives/dialog/DialogDescription.vue";
import DialogTitle from "../primitives/dialog/DialogTitle.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import type { NodeList, NodeVersions } from "../store/workspace";
import { useWorkspaceStore } from "../store/workspace";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "nodeInstall" }> }>();
const ui = useUiStore();
const workspace = useWorkspaceStore();

const versions = shallowRef<NodeVersions | string | null>(null);
const installed = shallowRef<NodeList | undefined>(undefined);
const typed = ref("");
const reading = new AbortController();
const command = ref<InstanceType<typeof Command> | null>(null);
onMounted(async () => {
  const [offered, list] = await Promise.all([
    workspace.nodeVersions(reading.signal),
    workspace.listNodes(),
  ]);
  installed.value = list;
  if (offered !== undefined) versions.value = offered;
  await nextTick();
  if (typed.value === "") command.value?.highlight();
});
onUnmounted(() => {
  reading.abort();
});

const placeholder = computed(() =>
  installed.value?.installer === undefined || installed.value.installer === null
    ? "Install Node: a version"
    : `Install Node with ${installed.value.installer}: a version`,
);
const have = computed(() => new Set(installed.value?.nodes.map((node) => node.version) ?? []));
const minimum = computed(() => installed.value?.minimum ?? 26);

/** The typed text when it is a version node.install takes, without its v; `usable` false below the kernels'
 * minimum, which the row says. */
const exact = computed(() => {
  if (!isNodeInstallVersion(typed.value)) return null;
  const version = typed.value.trim().replace(/^v/u, "");
  return { version, usable: Number.parseInt(version, 10) >= minimum.value };
});

const rows = computed(() => {
  const answer = versions.value;
  if (answer === null || typeof answer === "string") return [];
  // the lines the kernels cannot run on are left out: a typed older version still says why it is refused
  return answer.versions
    .filter((each) => each.usable)
    .map((each) => ({
      version: each.version,
      line: each.lts === null ? "Current" : `LTS ${each.lts}`,
      detail: have.value.has(each.version) ? "installed" : (each.date ?? ""),
      disabled: have.value.has(each.version),
    }));
});

function onTyped(event: Event): void {
  if (event.target instanceof HTMLInputElement) typed.value = event.target.value;
}

function install(version: string): void {
  ui.overlay = null;
  void workspace.installNode(version);
}
const tag =
  "ui:shrink-0 ui:rounded-small ui:bg-well ui:px-1 ui:text-[0.6875rem] ui:leading-4 ui:text-fg-2";
const icon = "ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5";
const busy = computed(() => workspace.installing !== null);
</script>

<template>
  <Dialog :open="true" @update:open="ui.overlay = null">
    <DialogContent
      :show-close-button="false"
      data-testid="node-install"
      :data-kind="props.overlay.kind"
      data-overlay
      class="ui:inset-bs-[15vh] ui:translate-y-[0] ui:gap-0 ui:overflow-clip ui:border-border-2 ui:bg-surface ui:p-0 ui:max-inline-[min(35rem,calc(100%-2rem))]"
      @open-auto-focus="focusField"
    >
      <DialogTitle class="ui:visually-hidden">{{ placeholder }}</DialogTitle>
      <DialogDescription class="ui:visually-hidden">{{ placeholder }}</DialogDescription>
      <Command ref="command" class="ui:bg-surface ui:min-inline-0">
        <CommandInput
          :placeholder="placeholder"
          :aria-label="placeholder"
          class="ui:border-0"
          @input="onTyped"
          ><Kbd>Esc</Kbd></CommandInput
        >
        <CommandList :aria-label="placeholder">
          <!-- the list's own row, outside the filter: it is what was typed -->
          <ListboxItem
            v-if="exact !== null"
            :value="`typed ${typed}`"
            :disabled="busy || !exact.usable"
            data-testid="node-install-typed"
            class="ui:relative ui:m-1 ui:flex ui:cursor-default ui:items-center ui:gap-2 ui:rounded-small ui:px-2 ui:py-1.5 ui:text-ui ui:select-none ui:data-[disabled]:pointer-events-none ui:data-[disabled]:opacity-45 ui:data-[highlighted]:bg-accent-soft ui:data-[highlighted]:text-fg"
            @select="install(exact.version)"
          >
            <Download :class="icon" aria-hidden="true" />
            <span class="ui:shrink-0">Node {{ exact.version }}</span>
            <span v-if="!exact.usable" class="ui:text-small ui:text-muted"
              >needs Node {{ minimum }}+</span
            >
          </ListboxItem>
          <CommandEmpty v-if="exact === null" class="ui:py-2 ui:text-muted"
            >No version</CommandEmpty
          >
          <CommandGroup>
            <CommandItem v-if="versions === null" value="loading" disabled>Loading…</CommandItem>
            <CommandItem
              v-else-if="typeof versions === 'string'"
              value="failed"
              disabled
              class="ui:whitespace-normal"
              >{{ versions }}</CommandItem
            >
            <CommandItem
              v-for="row in rows"
              :key="row.version"
              :value="`${row.version} ${row.line}`"
              :disabled="row.disabled || busy"
              data-testid="node-install-item"
              @select="install(row.version)"
            >
              <Download :class="icon" aria-hidden="true" />
              <span class="ui:shrink-0">Node {{ row.version }}</span>
              <span :class="tag">{{ row.line }}</span>
              <span class="ui:ellipsis ui:text-small ui:text-muted ui:min-inline-0">{{
                row.detail
              }}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
</template>
