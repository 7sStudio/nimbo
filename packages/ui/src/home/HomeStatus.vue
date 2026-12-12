<!-- HomeStatus: Home's status bar, as VS Code's: the git branch and its sync item inside a repository (a click on the branch opens Checkout to…), how many notebooks the list shows of the workspace's ("4 of 5 notebooks" while a folder or a search narrows it), how many kernels run, and the workspace folder's name (its path, the server's version and the daemon's pid in its tooltip). -->
<script setup lang="ts">
import { ArrowUpCircle, Folder, X } from "@lucide/vue";
import { computed } from "vue";

import { plural } from "../app/models";
import Tip from "../primitives/tooltip/Tip.vue";
import { useUpdatesStore } from "../store/updates";

const props = defineProps<{
  root: string;
  notebooks: number;
  /** How many the list shows now. */
  shown: number;
  running: number;
  version: string;
  pid: number | null;
  loaded: boolean;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
const updates = useUpdatesStore();
const count = computed(() =>
  props.shown === props.notebooks
    ? plural(props.notebooks, "notebook")
    : `${String(props.shown)} of ${plural(props.notebooks, "notebook")}`,
);
const name = computed(
  () => props.root.split(/[\\/]/u).findLast((part) => part !== "") ?? props.root,
);
/** The tooltip's second line: the server's version and the daemon's pid. */
const about = computed(
  () =>
    [
      ...(props.version === "" ? [] : [`nimbo ${props.version}`]),
      ...(props.pid === null ? [] : [`daemon pid ${String(props.pid)}`]),
    ].join(" · ") || undefined,
);
</script>

<template>
  <footer
    class="ui:flex ui:items-center ui:gap-4 ui:px-2.5 ui:text-tiny ui:whitespace-nowrap ui:text-muted ui:block-full ui:min-inline-0"
  >
    <span v-if="props.loaded" data-testid="summary">{{ count }}</span>
    <span v-if="props.loaded && props.running > 0" data-testid="running-count">{{
      `${plural(props.running, "kernel")} running`
    }}</span>
    <span class="ui:flex ui:flex-1 ui:min-inline-0" data-testid="workspace-path">
      <Tip :label="props.root" :detail="about" :disabled="props.root === ''">
        <span
          class="ui:flex ui:items-center ui:gap-1 ui:rounded-control ui:min-inline-0"
          :tabindex="props.root === '' ? undefined : 0"
          ><Folder
            v-if="props.root !== ''"
            class="ui:shrink-0 ui:block-3 ui:inline-3"
            aria-hidden="true"
          /><span class="ui:ellipsis ui:min-inline-0">{{ name }}</span></span
        >
      </Tip>
    </span>
    <span
      v-if="updates.availableVersion !== null"
      class="ui:inline-flex ui:shrink-0 ui:items-center ui:gap-0.5"
    >
      <Tip label="Update available" detail="Click to view release notes and upgrade">
        <button
          type="button"
          data-testid="update-notice"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1.25 ui:font-inherit ui:font-medium ui:text-hot ui:block-5.5 ui:hover:bg-well"
          @click="emit('command', 'ui.about.open')"
        >
          <ArrowUpCircle class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
          <span>Update v{{ updates.availableVersion }}</span>
        </button>
      </Tip>
      <Tip label="Dismiss update notice">
        <button
          type="button"
          data-testid="update-dismiss"
          aria-label="Dismiss update notice"
          class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-4.5 ui:inline-4.5 ui:hover:bg-well ui:hover:text-fg"
          @click="updates.dismiss()"
        >
          <X class="ui:block-3 ui:inline-3" aria-hidden="true" />
        </button>
      </Tip>
    </span>
  </footer>
</template>
