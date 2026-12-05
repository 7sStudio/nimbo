<!-- StatusBar: information only, as VS Code's and Jupyter's: on the left the git branch and its sync item (inside a repository; a click on the branch opens Checkout to…), the kernel's state (a click opens the restart menu), its Node (a click opens the Node picker), the page's state while it is not attached, the errors and warnings, as VS Code counts them (a click opens the Problems tab, or hides it while it shows), the routes listening and, while execution.autoRunDependents runs dependents, how many are left (a click interrupts); on the right the keyboard mode, the selected cell, "Folded" while Fold All folds every cell, the caret's line and column while a cell is edited, the cell's language and, last, the panel toggle: it shows or hides the bottom panel (Cmd J, View > Panel) and is pressed while the panel shows, so a hidden panel always has a way back. The status region announces state changes only; the ticking elapsed time is hidden from it. -->
<script setup lang="ts">
import { computed } from "vue";

import StopIcon from "../primitives/stop-icon/StopIcon.vue";
import Tooltip from "../primitives/tooltip/Tooltip.vue";
import TooltipContent from "../primitives/tooltip/TooltipContent.vue";
import TooltipTrigger from "../primitives/tooltip/TooltipTrigger.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import { keysShown } from "../keyboard/keymap";
import { isMac } from "../keyboard/modes";
import type { ClusterModel, StatusModel } from "./models";
import StatusBranch from "./StatusBranch.vue";
import { plural } from "./models";
import PanelToggle from "./PanelToggle.vue";
import StatusProblems from "./StatusProblems.vue";

const props = defineProps<{
  model: StatusModel;
  cluster: ClusterModel;
  /** The git branch, `main*` while dirty; null outside a repository. */
  branch?: string | null;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();

const kernelWords: Record<ClusterModel["kernel"], string> = {
  starting: "starting",
  idle: "idle",
  busy: "busy",
  paused: "paused in debugger",
  dead: "exited",
  unknown: "unknown",
  stopped: "stopped",
};
const pageWords: Record<ClusterModel["page"], string> = {
  attached: "attached",
  none: "none attached",
  viewOnly: "view only",
  window: "debug window",
  connecting: "connecting",
  reconnecting: "reconnecting",
  closed: "disconnected",
  waiting: "waiting",
};
/** What the page's state means, its tooltip's second line: where client cells run. */
const pageMeaning: Record<ClusterModel["page"], string> = {
  attached: "Client cells run in this tab",
  none: "No tab runs client cells",
  viewOnly: "Another tab runs client cells",
  window: "The debug window runs client cells",
  connecting: "Joining the daemon",
  reconnecting: "Connection lost",
  closed: "No daemon connection",
  waiting: "Notebook closed",
};
/** A kernel to speak of: its Node is shown beside it, not for a closed notebook's or an unknown one. */
const hasKernel = computed(
  () => props.cluster.kernel !== "unknown" && props.cluster.kernel !== "stopped",
);
const pid = computed(() =>
  props.cluster.pid === null ? undefined : `pid ${String(props.cluster.pid)}`,
);
const title = (words: string) => words.replace(/(^|\s)\p{Ll}/gu, (start) => start.toUpperCase());
const item =
  "ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.25 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1 ui:block-5.5 ui:hover:bg-well ui:hover:text-fg";
const word = "ui:font-medium ui:text-fg-2";
const nodeKeys = keysShown("ui.nodePicker.open", isMac(navigator.userAgent));
</script>

<template>
  <footer
    class="ui:flex ui:items-center ui:gap-3 ui:px-2 ui:text-tiny ui:whitespace-nowrap ui:text-muted ui:block-full ui:min-inline-0"
  >
    <StatusBranch
      v-if="props.branch != null"
      :branch="props.branch"
      command="ui.git.checkout"
      :args="{}"
      @command="(id, args) => emit('command', id, args)"
    />
    <div
      role="status"
      aria-label="Kernel and page"
      data-anchor="restart-cluster"
      class="ui:flex ui:items-center ui:gap-2"
    >
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            aria-haspopup="menu"
            :aria-expanded="props.cluster.menuOpen"
            :class="item"
            data-testid="kernel-state"
            :data-state="props.cluster.kernel"
            @click="emit('command', 'ui.restartMenu.open', { from: 'cluster' })"
          >
            Kernel
            <span
              :class="[
                word,
                props.cluster.kernel === 'dead' ? 'ui:text-err' : '',
                props.cluster.kernel === 'busy' ? 'ui:text-hot' : '',
              ]"
              >{{ kernelWords[props.cluster.kernel] }}</span
            >
            <span v-if="props.cluster.exit">{{ props.cluster.exit }}</span>
            <span v-if="props.cluster.elapsed" aria-hidden="true" data-testid="kernel-elapsed">{{
              props.cluster.elapsed
            }}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <span :class="pid ? 'ui:font-medium' : ''"
            >Kernel {{ title(kernelWords[props.cluster.kernel]) }}</span
          >
          <span v-if="pid" class="ui:block ui:text-pop-muted">{{ pid }}</span>
        </TooltipContent>
      </Tooltip>
      <Tip
        v-if="props.cluster.node !== null && hasKernel"
        label="Select Kernel Node"
        :keys="nodeKeys"
        :detail="`Node ${props.model.node}`"
      >
        <button
          type="button"
          :class="item"
          data-testid="kernel-node"
          @click="emit('command', 'ui.nodePicker.open')"
        >
          Node {{ props.cluster.node }}
        </button>
      </Tip>
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            v-show="props.cluster.page !== 'attached'"
            type="button"
            aria-haspopup="menu"
            :aria-expanded="props.cluster.menuOpen"
            :class="item"
            data-testid="page-state"
            :data-state="props.cluster.page"
            @click="emit('command', 'ui.restartMenu.open', { from: 'cluster' })"
          >
            Page
            <span :class="[word, props.cluster.page === 'closed' ? 'ui:text-err' : '']">{{
              pageWords[props.cluster.page]
            }}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <span class="ui:font-medium">Page {{ title(pageWords[props.cluster.page]) }}</span>
          <span class="ui:block ui:text-pop-muted">{{ pageMeaning[props.cluster.page] }}</span>
        </TooltipContent>
      </Tooltip>
    </div>
    <StatusProblems
      :errors="props.model.errors"
      :warnings="props.model.warnings"
      :shown="props.model.problemsShown"
      :class="item"
      @command="(id, args) => emit('command', id, args)"
    />
    <button
      v-if="props.model.routes > 0"
      type="button"
      :class="item"
      data-testid="status-routes"
      @click="emit('command', 'ui.panel.open', { which: 'routes' })"
    >
      {{ plural(props.model.routes, "route") }}
    </button>
    <Tip
      v-if="props.model.autoRun > 0"
      :label="`${plural(props.model.autoRun, 'cell')} to Auto-Run`"
      :detail="props.model.runsOff ? undefined : 'Interrupt'"
    >
      <button
        type="button"
        :class="item"
        data-testid="status-auto-run"
        :disabled="props.model.runsOff"
        @click="emit('command', 'kernel.interrupt')"
      >
        Auto-run <span :class="[word, 'ui:text-hot']">{{ props.model.autoRun }}</span>
        <StopIcon
          v-if="!props.model.runsOff"
          class="ui:block-2.5 ui:inline-2.5"
          aria-hidden="true"
        />
      </button>
    </Tip>
    <span class="ui:flex-1" />
    <Tip :label="props.model.mode === 'edit' ? 'Edit Mode' : 'Command Mode'" detail="Keyboard Mode">
      <span
        data-testid="mode"
        :data-mode="props.model.mode"
        tabindex="0"
        class="ui:rounded-control ui:font-medium ui:text-fg-2"
        >{{ props.model.mode === "edit" ? "Edit" : "Command" }}</span
      >
    </Tip>
    <template v-if="props.model.cell !== null">
      <span data-testid="where">Cell {{ props.model.cell.number }}/{{ props.model.cell.of }}</span>
      <span v-if="props.model.folded" data-testid="folded">Folded</span>
      <span v-if="props.model.caret !== null" data-testid="caret"
        >Ln {{ props.model.caret.line }}, Col {{ props.model.caret.column }}</span
      >
      <span>{{ props.model.cell.language }}</span>
    </template>
    <PanelToggle
      :open="props.model.bottom"
      :class="item"
      @command="(id: string) => emit('command', id)"
    />
  </footer>
</template>
