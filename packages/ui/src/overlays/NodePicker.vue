<!-- NodePicker: the kernel's Node, as VS Code's kernel picker and JetBrains' interpreter list: a filter, the machine's Nodes newest first (the one the kernels run on checked, each tagged with where it was found and the one .nvmrc asks for; too old ones dimmed with why), then Install Node…, Use .nvmrc and Write .nvmrc. Choosing a Node writes it for the workspace and restarts this notebook's kernel on it (asking first while a cell runs); Esc closes. -->
<script setup lang="ts">
import { isNodeInstallVersion } from "@jsnb/core";
import type { NodeSource } from "@jsnb/core";
import { Check, Download, ExternalLink, Pin, Undo2 } from "@lucide/vue";
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import { useDispatcher } from "../commands/dispatch";
import Command from "../primitives/command/Command.vue";
import CommandEmpty from "../primitives/command/CommandEmpty.vue";
import CommandGroup from "../primitives/command/CommandGroup.vue";
import CommandInput from "../primitives/command/CommandInput.vue";
import CommandItem from "../primitives/command/CommandItem.vue";
import CommandList from "../primitives/command/CommandList.vue";
import CommandSeparator from "../primitives/command/CommandSeparator.vue";
import { focusField } from "../primitives/command/typeAhead";
import Dialog from "../primitives/dialog/Dialog.vue";
import DialogContent from "../primitives/dialog/DialogContent.vue";
import DialogDescription from "../primitives/dialog/DialogDescription.vue";
import DialogTitle from "../primitives/dialog/DialogTitle.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import { useNotebookStore } from "../store/notebook";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import type { NodeList } from "../store/workspace";
import { useWorkspaceStore } from "../store/workspace";
import { shortPath, sourceNames } from "./nodeRows";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "nodePicker" }> }>();
const ui = useUiStore();
const workspace = useWorkspaceStore();
const notebook = useNotebookStore();
const dispatcher = useDispatcher();
const placeholder = "Select the kernel's Node";

const list = shallowRef<NodeList | null | undefined>(null);
const command = ref<InstanceType<typeof Command> | null>(null);
onMounted(async () => {
  list.value = await workspace.listNodes();
  // a failure was reported: nothing to pick from
  if (list.value === undefined && ui.overlay?.kind === "nodePicker") ui.overlay = null;
  await nextTick();
  // the version .nvmrc asks for and nothing installed matches, else the Node the kernels run on: Enter keeps it
  const rows = document.querySelector('[data-testid="node-picker"]');
  command.value?.highlight(
    rows?.querySelector('[data-testid="node-pick-wanted"]') ??
      rows?.querySelector('[data-testid="node-pick-item"][data-current]'),
  );
});

type Row = {
  readonly key: string;
  readonly label: string;
  readonly tags: readonly string[];
  readonly detail: string;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly path: string;
};

const rows = computed<readonly Row[]>(() => {
  const answer = list.value;
  if (answer === null || answer === undefined) return [];
  const { current, wanted } = answer;
  const checked =
    answer.nodes.find((node) => node.path === current.path) ??
    (current.from === "daemon"
      ? answer.nodes.find((node) => node.sources.includes("daemon"))
      : undefined);
  return answer.nodes.map((node) => ({
    key: node.path,
    label: `Node ${node.version}`,
    tags: [
      ...node.sources.map((source: NodeSource) => sourceNames[source]),
      ...(wanted?.path === node.path ? [wanted.file] : []),
    ],
    detail: node.reason ?? shortPath(node.path),
    current: node === checked,
    disabled: !node.usable,
    path: node.path,
  }));
});

/** The version .nvmrc asks for when none installed matches it. */
const missing = computed(() => {
  const wanted = list.value?.wanted;
  return wanted?.version === null ? wanted : null;
});

const close = () => {
  ui.overlay = null;
};

/** The kernel restarts on the Node chosen, when one runs: a dead or stopped one starts on it at the next run. */
function restartKernel(): void {
  const state = notebook.mirror.notebook?.kernel.state;
  if (state === "idle" || state === "busy" || state === "paused")
    void dispatcher.dispatch("kernel.restart");
}

async function choose(row: Row): Promise<void> {
  close();
  if (row.current) return;
  if ((await workspace.useNode({ path: row.path })) !== undefined) restartKernel();
}

async function useFiles(): Promise<void> {
  close();
  if ((await workspace.useNode({ reset: true })) !== undefined) restartKernel();
}

/** Install Node…: the versions on offer, or nvm's install page when no manager is found. */
function install(): void {
  if (list.value?.installer === null) {
    close();
    window.open("https://github.com/nvm-sh/nvm#installing-and-updating", "_blank", "noopener");
  } else ui.overlay = { kind: "nodeInstall" };
}

/** The version .nvmrc asks for, installed at once when it is a plain version, and the kernel restarted on it; an alias
 * (lts/jod, node) is picked from the versions on offer. */
async function installWanted(): Promise<void> {
  const spec = missing.value?.spec.trim();
  if (list.value?.installer === null || spec === undefined || !isNodeInstallVersion(spec)) {
    install();
    return;
  }
  close();
  if ((await workspace.installNode(spec)) !== undefined) restartKernel();
}

const installer = computed(() =>
  list.value?.installer === null ? (list.value.missing ?? "nvm not found") : list.value?.installer,
);
const showUseFiles = computed(
  () => list.value?.current.from === "setting" && list.value.wanted !== null,
);
const showPin = computed(() => {
  const answer = list.value;
  return (
    answer !== null &&
    answer !== undefined &&
    answer.current.version !== "unknown" &&
    answer.wanted?.path !== answer.current.path
  );
});
const tag =
  "ui:shrink-0 ui:rounded-small ui:bg-well ui:px-1 ui:text-[0.6875rem] ui:leading-4 ui:text-fg-2";
const icon = "ui:shrink-0 ui:block-3.5 ui:inline-3.5";
</script>

<template>
  <Dialog :open="true" @update:open="close">
    <DialogContent
      :show-close-button="false"
      data-testid="node-picker"
      :data-kind="props.overlay.kind"
      data-overlay
      class="ui:inset-bs-[15vh] ui:translate-y-[0] ui:gap-0 ui:overflow-clip ui:border-border-2 ui:bg-surface ui:p-0 ui:max-inline-[min(40rem,calc(100%-2rem))]"
      @open-auto-focus="focusField"
    >
      <DialogTitle class="ui:visually-hidden">{{ placeholder }}</DialogTitle>
      <DialogDescription class="ui:visually-hidden">{{ placeholder }}</DialogDescription>
      <Command ref="command" class="ui:bg-surface ui:min-inline-0">
        <CommandInput :placeholder="placeholder" :aria-label="placeholder" class="ui:border-0"
          ><Kbd>Esc</Kbd></CommandInput
        >
        <CommandList :aria-label="placeholder">
          <CommandEmpty>No match.</CommandEmpty>
          <CommandGroup v-if="list === null">
            <CommandItem value="loading" disabled>Loading…</CommandItem>
          </CommandGroup>
          <CommandGroup v-if="missing !== null">
            <CommandItem
              :value="`install ${missing.spec}`"
              data-testid="node-pick-wanted"
              @select="installWanted"
            >
              <Download :class="[icon, 'ui:text-hot']" aria-hidden="true" />
              <span class="ui:shrink-0">Install Node {{ missing.spec }}</span>
              <span :class="tag">{{ missing.file }}</span>
            </CommandItem>
          </CommandGroup>
          <CommandGroup>
            <CommandItem
              v-for="row in rows"
              :key="row.key"
              :value="`${row.label} ${row.tags.join(' ')} ${row.path}`"
              :disabled="row.disabled"
              :aria-current="row.current ? 'true' : undefined"
              :data-current="row.current ? '' : undefined"
              data-testid="node-pick-item"
              @select="choose(row)"
            >
              <Check
                :class="[icon, row.current ? 'ui:text-fg' : 'ui:invisible']"
                aria-hidden="true"
              />
              <span class="ui:shrink-0">{{ row.label }}</span>
              <span v-for="each in row.tags" :key="each" :class="tag">{{ each }}</span>
              <span class="ui:ellipsis ui:text-small ui:text-muted ui:min-inline-0">{{
                row.detail
              }}</span>
            </CommandItem>
          </CommandGroup>
          <CommandSeparator v-if="list !== null" />
          <CommandGroup v-if="list !== null">
            <CommandItem value="Install Node" data-testid="node-pick-install" @select="install">
              <component
                :is="list?.installer === null ? ExternalLink : Download"
                :class="[icon, 'ui:text-muted']"
                aria-hidden="true"
              />
              <span class="ui:shrink-0">Install Node…</span>
              <span class="ui:ellipsis ui:text-small ui:text-muted ui:min-inline-0">{{
                installer
              }}</span>
            </CommandItem>
            <CommandItem
              v-if="showUseFiles"
              :value="`Use ${list?.wanted?.file ?? ''}`"
              data-testid="node-pick-use-files"
              @select="useFiles"
            >
              <Undo2 :class="[icon, 'ui:text-muted']" aria-hidden="true" />
              <span class="ui:shrink-0">Use {{ list?.wanted?.file }}</span>
              <span class="ui:ellipsis ui:text-small ui:text-muted ui:min-inline-0">{{
                list?.wanted?.spec
              }}</span>
            </CommandItem>
            <CommandItem
              v-if="showPin"
              value="Write .nvmrc"
              data-testid="node-pick-pin"
              @select="
                () => {
                  close();
                  void workspace.pinNode();
                }
              "
            >
              <Pin :class="[icon, 'ui:text-muted']" aria-hidden="true" />
              <span class="ui:shrink-0">Write .nvmrc</span>
              <span class="ui:ellipsis ui:text-small ui:text-muted ui:min-inline-0">{{
                list?.current.version
              }}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
</template>
