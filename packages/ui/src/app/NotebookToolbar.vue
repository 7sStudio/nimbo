<!-- NotebookToolbar: the row above the cells, as VS Code's, Cursor's and Jupyter's notebook toolbars: add a server, client or markdown cell; Run All, Run Stale (while some results are out of date), Interrupt, Restart, Clear All Outputs and More (the rest of the notebook's actions); on the right the cell run last and the kernel (its Node and state; a click opens the Node picker, and a version .nvmrc asks for that is not installed shows beside it). It fits the width it has (toolbarFit.ts): words give way to icons, the add buttons merge into one "+", and what still does not fit moves to More, lowest priority first; the kernel always shows whole. One tab stop, the arrow keys move between the items. Every control dispatches a command id. -->
<script setup lang="ts">
import type { CellType } from "@jsnb/core";
import {
  Bug,
  Check,
  CircleSlash,
  Ellipsis,
  FastForward,
  History,
  LoaderCircle,
  Locate,
  Plus,
  RotateCcw,
} from "@lucide/vue";
import { DropdownMenuTrigger } from "reka-ui";
import type { Component } from "vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import { typeTone } from "../cells/tones";
import TypeIcon from "../cells/TypeIcon.vue";
import { typeName } from "../cells/types";
import { useDispatcher } from "../commands/dispatch";
import { keysFor, keysShown } from "../keyboard/keymap";
import type { MenuItem } from "../overlays/menus";
import { typeIcons } from "../overlays/menus";
import MenuItems from "../overlays/MenuItems.vue";
import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import StopIcon from "../primitives/stop-icon/StopIcon.vue";
import Tooltip from "../primitives/tooltip/Tooltip.vue";
import TooltipContent from "../primitives/tooltip/TooltipContent.vue";
import TooltipTrigger from "../primitives/tooltip/TooltipTrigger.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import type { ClusterModel, TopBarModel } from "./models";
import { inspectorPort } from "./models";
import ToolbarButton from "./ToolbarButton.vue";
import type { Fixed, Forms, Tool, ToolKey } from "./toolbarFit";
import { adds, fit, moreOf, rulesOf, runs, toolKeys } from "./toolbarFit";

const props = defineProps<{
  model: TopBarModel;
  cluster: ClusterModel;
  /** The running cell, else the one run last in this kernel; null before any run. */
  lastRun: { readonly cell: string; readonly number: number; readonly running: boolean } | null;
  mac: boolean;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
const dispatcher = useDispatcher();

type Args = Record<string, unknown>;
const run = (id: string, args?: Args) => {
  emit("command", id, args);
};
const types: readonly CellType[] = ["server", "client", "markdown"];
const addKey: Readonly<Record<CellType, ToolKey>> = {
  server: "addServer",
  client: "addClient",
  markdown: "addMarkdown",
};

const icon = "ui:shrink-0 ui:block-3.5 ui:inline-3.5";
const button =
  "ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-1.75 ui:font-inherit ui:text-tiny ui:font-medium ui:whitespace-nowrap ui:text-fg-2 ui:block-6.5 ui:hover:bg-well ui:hover:text-fg ui:disabled:pointer-events-none ui:disabled:opacity-45 ui:aria-expanded:bg-well ui:data-[state=open]:bg-well";
const rule = "ui:mx-1 ui:shrink-0 ui:border-s ui:border-well ui:block-4";

type Entry = Tool & {
  readonly key: ToolKey;
  /** Its name in the tooltip and in More. */
  readonly tip: string;
  readonly command: string;
  readonly args?: Args;
  readonly testid: string;
  /** Its icon as a line of More. */
  readonly menuIcon?: Component;
};

/** The items that can give way, in the bar's order. */
const tools = computed<readonly Entry[]>(() => {
  const off = props.model.runsOff;
  const list: Entry[] = types.map((type) => ({
    key: addKey[type],
    label: typeName[type],
    tip: `Add ${typeName[type]} Cell`,
    icons: [
      { is: Plus, class: icon },
      {
        is: TypeIcon,
        props: { type },
        class: `ui:-ms-1 ui:shrink-0 ui:block-3 ui:inline-3 ${typeTone[type]}`,
      },
    ],
    command: "ui.cell.addBelow",
    args: { type },
    menuIcon: typeIcons[type],
    disabled: off,
    testid: `toolbar-add-${type}`,
  }));
  list.push({
    key: "runAll",
    label: "Run All",
    tip: "Run All",
    icons: [{ is: FastForward, class: `${icon} ui:text-hot` }],
    command: "notebook.run",
    args: { select: "all" },
    disabled: off,
    testid: "toolbar-run-all",
  });
  const stale = props.model.staleCount;
  if (stale > 0)
    list.push({
      key: "runStale",
      label: "Run Stale",
      chip: String(stale),
      tip: `Run ${String(stale)} Stale ${stale === 1 ? "Cell" : "Cells"}`,
      icons: [{ is: History, class: icon }],
      command: "notebook.run",
      args: { select: { stale: true } },
      disabled: off,
      testid: "toolbar-run-stale",
    });
  list.push(
    {
      key: "interrupt",
      label: "Interrupt",
      tip: "Interrupt",
      icons: [
        {
          is: StopIcon,
          class: `${icon} ${props.model.busy && !off ? "ui:text-err-text" : "ui:text-muted"}`,
        },
      ],
      command: "kernel.interrupt",
      menuIcon: StopIcon,
      disabled: off || !props.model.busy,
      testid: "toolbar-interrupt",
    },
    {
      key: "restart",
      label: "Restart",
      tip: "Restart Kernel",
      icons: [{ is: RotateCcw, class: icon }],
      command: "kernel.restart",
      disabled: off,
      testid: "toolbar-restart",
    },
    {
      key: "clear",
      label: "Clear All",
      tip: "Clear All Outputs",
      icons: [{ is: CircleSlash, class: icon }],
      command: "notebook.clearOutputs",
      disabled: off,
      testid: "toolbar-clear",
    },
  );
  const last = props.lastRun;
  if (last !== null)
    list.push({
      key: "lastRun",
      label: last.running ? "Running" : "Last run",
      short: `cell ${String(last.number)}`,
      tip: `Go to Cell ${String(last.number)}`,
      icons: [
        last.running
          ? { is: LoaderCircle, class: `${icon} ui:text-hot ui:motion-safe:animate-spin` }
          : { is: Locate, class: icon },
      ],
      command: "ui.select",
      args: { cell: last.cell },
      disabled: false,
      muted: true,
      testid: "toolbar-last-run",
    });
  return list;
});
const byKey = computed(() => new Map(tools.value.map((tool) => [tool.key, tool])));
const present = computed(() => new Set(byKey.value.keys()));

const forms = shallowRef<Forms>(
  fit({ available: Infinity, gap: 0, rule: 0, more: 0, plus: 0, kernel: 0, tools: {} }),
);
const inBar = (key: ToolKey) => present.value.has(key) && forms.value[key] !== "menu";
const shown = (keys: readonly ToolKey[]): readonly Entry[] =>
  keys.flatMap((key) => {
    const tool = byKey.value.get(key);
    return tool !== undefined && forms.value[key] !== "menu" ? [tool] : [];
  });
const merged = computed(() => forms.value.addServer === "merged");
const rules = computed(() => rulesOf(forms.value, present.value));
const formOf = (key: ToolKey): "label" | "icon" =>
  forms.value[key] === "label" ? "label" : "icon";
const keysOf = (tool: Entry) => keysShown(tool.command, props.mac, tool.args);

type Item = Extract<MenuItem, { kind: "item" }>;
/** Whether an item of More or of "+" can run: a moved item is off where its button was, the rest asks the dispatcher. */
const off = new WeakMap<Item, boolean>();
const entry = (label: string, command: string, args?: Args): Item => {
  const keys = keysFor(command, args);
  return { kind: "item", label, command, ...(args ? { args } : {}), ...(keys ? { keys } : {}) };
};
const moved = (tool: Entry, label = tool.tip, icon?: Component): Item => {
  const item = { ...entry(label, tool.command, tool.args), ...(icon ? { icon } : {}) };
  off.set(item, tool.disabled);
  return item;
};
const line: MenuItem = { kind: "separator" };
const addItems = computed<readonly Item[]>(() =>
  types.flatMap((type) => {
    const tool = byKey.value.get(addKey[type]);
    return tool === undefined ? [] : [moved(tool, tool.tip, tool.menuIcon)];
  }),
);
const fixed: Readonly<Record<Fixed, () => Item>> = {
  runAbove: () => entry("Run All Above", "ui.run.above"),
  runBelow: () => entry("Run Cell and Below", "ui.run.below"),
  restartRunAll: () => entry("Restart Kernel and Run All", "ui.kernel.restartRunAll"),
  restartAll: () => entry("Restart Kernel and Page", "kernel.restart", { all: true }),
  restartPage: () => entry("Restart Page", "realm.restart"),
  clearCell: () => entry("Clear Cell Output", "ui.cell.clearOutput"),
  collapseAll: () => entry("Collapse All Sections", "ui.sections.collapseAll"),
  expandAll: () => entry("Expand All Sections", "ui.sections.expandAll"),
};
const isFixed = (key: ToolKey | Fixed): key is Fixed => key in fixed;
const toItem = (key: ToolKey | Fixed): Item | null => {
  if (isFixed(key)) return fixed[key]();
  const tool = byKey.value.get(key);
  if (key === "runStale" && tool === undefined)
    return entry("Run Stale Cells", "notebook.run", { select: { stale: true } });
  if (tool === undefined) return null;
  if (key === "runStale") return moved(tool, `Run Stale Cells (${tool.chip ?? ""})`);
  return moved(tool, tool.tip, tool.menuIcon);
};
/** More: what the bar does not show now, where it belongs among the notebook's other actions. */
const more = computed<readonly MenuItem[]>(() =>
  moreOf(forms.value, present.value).flatMap((group, at) => {
    const items = group.flatMap((key) => toItem(key) ?? []);
    return at === 0 ? items : [line, ...items];
  }),
);
const available = (item: Item) => {
  const moving = off.get(item);
  return moving === undefined ? dispatcher.available(item.command, item.args) : !moving;
};

const kernelWords: Record<ClusterModel["kernel"], string> = {
  starting: "starting",
  idle: "idle",
  busy: "busy",
  paused: "paused",
  dead: "exited",
  unknown: "unknown",
  stopped: "stopped",
};
/** The kernel's dot: filled while it works, as Jupyter's busy circle; red once it exited. */
const dot = computed(() => {
  const { kernel } = props.cluster;
  if (kernel === "busy" || kernel === "starting") return "ui:bg-hot";
  if (kernel === "dead") return "ui:bg-err";
  if (kernel === "idle") return "ui:bg-ok";
  return "ui:bg-muted";
});
const node = computed(() => (props.cluster.node === null ? "Node" : `Node ${props.cluster.node}`));
const kernelLabel = computed(() => `${node.value}, ${kernelWords[props.cluster.kernel]}`);

/** The kernel button's dim tooltip line: the kernel's state and pid. */
const kernelDetail = computed(() => {
  const pid = props.cluster.pid === null ? "" : `, pid ${String(props.cluster.pid)}`;
  return `Kernel ${kernelWords[props.cluster.kernel]}${pid}`;
});

const port = computed(() => inspectorPort(props.cluster.inspectorUrl));
const inspectorLabel = computed(() => (port.value === null ? "Inspect" : `Inspect :${port.value}`));
const inspectorAriaLabel = computed(() =>
  port.value === null
    ? "Inspect — Copy Node inspector URL"
    : `Inspect :${port.value} — Copy Node inspector URL`,
);
const inspectorCopied = ref(false);
let inspectorCopiedTimer: ReturnType<typeof setTimeout> | null = null;
function clearInspectorCopied(): void {
  if (inspectorCopiedTimer !== null) {
    clearTimeout(inspectorCopiedTimer);
    inspectorCopiedTimer = null;
  }
}
function copyInspector(): void {
  run("ui.kernel.copyInspector");
  inspectorCopied.value = true;
  clearInspectorCopied();
  inspectorCopiedTimer = setTimeout(() => {
    inspectorCopied.value = false;
    inspectorCopiedTimer = null;
  }, 1600);
}

const bar = ref<HTMLElement | null>(null);
const ruler = ref<HTMLElement | null>(null);

/** Measures the bar and every item in each of its forms (the measuring row), and fits them. */
function refit(): void {
  const element = bar.value;
  const row = ruler.value;
  if (element === null || row === null) return;
  const px = (value: string | undefined) => Number.parseFloat(value ?? "") || 0;
  const width = (target: Element | null) => target?.getBoundingClientRect().width ?? 0;
  const style = getComputedStyle(element);
  const ruleElement = row.querySelector('[data-measure="rule"]');
  const ruleStyle = ruleElement === null ? undefined : getComputedStyle(ruleElement);
  const widths: Partial<Record<ToolKey, { label: number; icon: number }>> = {};
  for (const tool of tools.value)
    widths[tool.key] = {
      label: width(row.querySelector(`[data-measure="${tool.key}:label"]`)),
      icon: width(row.querySelector(`[data-measure="${tool.key}:icon"]`)),
    };
  const next = fit({
    available: element.clientWidth - px(style.paddingInlineStart) - px(style.paddingInlineEnd),
    gap: px(style.columnGap),
    rule: width(ruleElement) + px(ruleStyle?.marginInlineStart) + px(ruleStyle?.marginInlineEnd),
    more: width(element.querySelector('[data-tool="more"]')),
    plus: width(row.querySelector('[data-measure="plus"]')),
    inspector: width(element.querySelector('[data-tool="inspector"]')),
    kernel: width(element.querySelector('[data-tool="kernel"]')),
    tools: widths,
  });
  const current = forms.value;
  if (toolKeys.some((key) => next[key] !== current[key])) forms.value = next;
}

// the observer runs after layout and before paint, so a new fit is drawn in the same frame; what it changes (the bar's
// children) is never what it measures (the bar, the measuring row's items, the kernel), so it never loops
let observer: ResizeObserver | null = null;
/** Watches the bar, the kernel, More and each item of the measuring row (a column, as wide as its widest item, so
 * one item growing need not change it). */
function observe(): void {
  observer?.disconnect();
  const element = bar.value;
  if (element === null || observer === null) return;
  for (const target of [
    element,
    element.querySelector('[data-tool="inspector"]'),
    element.querySelector('[data-tool="kernel"]'),
    element.querySelector('[data-tool="more"]'),
    ...(ruler.value?.children ?? []),
  ])
    if (target !== null) observer.observe(target);
}
onMounted(() => {
  observer = new ResizeObserver(refit);
  refit();
  observe();
});
onBeforeUnmount(() => {
  clearInspectorCopied();
  observer?.disconnect();
  observer = null;
});
watch(
  tools,
  () => {
    observe();
    refit();
  },
  { flush: "post" },
);
watch(
  () => props.cluster.inspectorUrl,
  (next) => {
    clearInspectorCopied();
    inspectorCopied.value = false;
    const element = bar.value;
    if (
      next === null &&
      element !== null &&
      toolOf(document.activeElement)?.dataset.tool === "inspector" &&
      element.contains(document.activeElement)
    ) {
      void nextTick(() => {
        element.querySelector<HTMLElement>('[data-tool="kernel"]')?.focus();
      });
    }
  },
  { flush: "pre" },
);
watch(
  () => props.cluster.inspectorUrl,
  () => {
    observe();
    refit();
  },
  { flush: "post" },
);

/** One tab stop: the item focused last while it is still in the bar and on, else the first one that is. */
const focusedLast = ref<string | null>(null);
const order = computed<readonly string[]>(() => {
  const on = (key: ToolKey) => inBar(key) && byKey.value.get(key)?.disabled === false;
  const keys: string[] = merged.value
    ? props.model.runsOff
      ? []
      : ["plus"]
    : adds.filter((key) => on(key));
  keys.push(...runs.filter((key) => on(key)), "more");
  if (on("lastRun")) keys.push("lastRun");
  if (props.cluster.inspectorUrl !== null) keys.push("inspector");
  keys.push("kernel");
  return keys;
});
const tabStop = computed(() =>
  focusedLast.value !== null && order.value.includes(focusedLast.value)
    ? focusedLast.value
    : order.value[0],
);
const tabindex = (key: string) => (tabStop.value === key ? 0 : -1);
const toolOf = (element: EventTarget | Element | null): HTMLElement | null =>
  element instanceof Element ? element.closest<HTMLElement>("[data-tool]") : null;

function focusin(event: FocusEvent): void {
  const key = toolOf(event.target)?.dataset.tool;
  if (key !== undefined) focusedLast.value = key;
}
const steps: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };
function rove(event: KeyboardEvent): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const element = bar.value;
  const current = toolOf(event.target);
  if (element === null || current === null) return;
  const items = [...element.querySelectorAll<HTMLElement>("[data-tool]:not(:disabled)")];
  const at = items.indexOf(current);
  const step = steps[event.key];
  let next: HTMLElement | undefined;
  if (step !== undefined) next = items[(at + step + items.length) % items.length];
  else if (event.key === "Home") next = items[0];
  else if (event.key === "End") next = items.at(-1);
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

// an item that moves to More while it has the focus hands it to More, an add button to "+", "+" to the first add
// button when they come back, so the focus never falls to the page
watch(
  forms,
  (next) => {
    const element = bar.value;
    const key = toolOf(document.activeElement)?.dataset.tool;
    if (element === null || key === undefined || !element.contains(document.activeElement)) return;
    const tool = toolKeys.find((each) => each === key);
    let target: string | null = null;
    if (key === "plus" && next.addServer !== "merged")
      target = next.addServer === "menu" ? "more" : "addServer";
    else if (tool !== undefined && next[tool] === "menu") target = "more";
    else if (tool !== undefined && next[tool] === "merged") target = "plus";
    if (target === null) return;
    const to = target;
    void nextTick(() => {
      element.querySelector<HTMLElement>(`[data-tool="${to}"]`)?.focus();
    });
  },
  { flush: "pre" },
);
</script>

<template>
  <div
    ref="bar"
    role="toolbar"
    aria-label="Notebook"
    data-testid="notebook-toolbar"
    data-keys="own"
    class="ui:relative ui:flex ui:items-center ui:gap-0.5 ui:overflow-clip ui:border-be ui:border-well ui:bg-side ui:px-1.5 ui:block-(--nimbo-band) ui:min-inline-0"
    @keydown="rove"
    @focusin="focusin"
  >
    <DropdownMenu v-if="merged">
      <DropdownMenuTrigger as-child>
        <Tip label="Add Cell" side="bottom">
          <button
            type="button"
            :class="button"
            data-tool="plus"
            data-testid="toolbar-add"
            aria-label="Add Cell"
            :disabled="props.model.runsOff"
            :tabindex="tabindex('plus')"
          >
            <Plus :class="icon" aria-hidden="true" />
          </button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-overlay="menu"
        side="bottom"
        align="start"
        class="ui:min-inline-[13rem]"
      >
        <MenuItems
          :items="addItems"
          :mac="props.mac"
          overlay="menu"
          :available="available"
          @choose="(item) => run(item.command, item.args)"
        />
      </DropdownMenuContent>
    </DropdownMenu>
    <template v-else>
      <Tooltip v-for="tool in shown(adds)" :key="tool.key">
        <TooltipTrigger as-child>
          <ToolbarButton
            :tool="tool"
            :form="formOf(tool.key)"
            :data-tool="tool.key"
            :data-testid="tool.testid"
            :tabindex="tabindex(tool.key)"
            @click="run(tool.command, tool.args)"
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {{ tool.tip }}
          <Kbd v-if="keysOf(tool)">{{ keysOf(tool) }}</Kbd>
        </TooltipContent>
      </Tooltip>
    </template>
    <span v-if="rules.afterAdd" :class="rule" aria-hidden="true" />
    <Tooltip v-for="tool in shown(runs)" :key="tool.key">
      <TooltipTrigger as-child>
        <ToolbarButton
          :tool="tool"
          :form="formOf(tool.key)"
          :data-tool="tool.key"
          :data-testid="tool.testid"
          :tabindex="tabindex(tool.key)"
          @click="run(tool.command, tool.args)"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {{ tool.tip }}
        <Kbd v-if="keysOf(tool)">{{ keysOf(tool) }}</Kbd>
      </TooltipContent>
    </Tooltip>
    <span v-if="rules.beforeMore" :class="rule" aria-hidden="true" />
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Tip label="More Actions" side="bottom">
          <button
            type="button"
            :class="button"
            aria-label="More Actions"
            data-tool="more"
            data-testid="toolbar-more"
            :tabindex="tabindex('more')"
          >
            <Ellipsis :class="icon" aria-hidden="true" />
          </button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-overlay="menu"
        side="bottom"
        align="start"
        class="ui:min-inline-[15rem]"
      >
        <MenuItems
          :items="more"
          :mac="props.mac"
          overlay="menu"
          :available="available"
          @choose="(item) => run(item.command, item.args)"
        />
      </DropdownMenuContent>
    </DropdownMenu>
    <span class="ui:flex-1" />
    <Tooltip v-for="tool in shown(['lastRun'])" :key="tool.key">
      <TooltipTrigger as-child>
        <ToolbarButton
          :tool="tool"
          :form="formOf(tool.key)"
          :data-tool="tool.key"
          :data-testid="tool.testid"
          :tabindex="tabindex(tool.key)"
          @click="run(tool.command, tool.args)"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">{{ tool.tip }}</TooltipContent>
    </Tooltip>
    <span v-if="rules.beforeKernel" :class="rule" aria-hidden="true" />
    <Tooltip v-if="props.cluster.inspectorUrl !== null">
      <TooltipTrigger as-child>
        <button
          type="button"
          :class="[button, 'ui:font-mono ui:font-normal']"
          data-tool="inspector"
          data-testid="toolbar-inspector"
          data-part="copy-inspector"
          :aria-label="inspectorAriaLabel"
          :tabindex="tabindex('inspector')"
          @click="copyInspector"
        >
          <Check v-if="inspectorCopied" :class="[icon, 'ui:text-ok']" aria-hidden="true" />
          <Bug v-else :class="icon" aria-hidden="true" />
          {{ inspectorLabel }}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <span class="ui:font-medium">Copy Node inspector URL</span>
        <span class="ui:block ui:font-mono ui:text-pop-muted">{{
          props.cluster.inspectorUrl
        }}</span>
        <span class="ui:block ui:text-pop-muted">
          Paste in Chrome DevTools (chrome://inspect) or VS Code / Cursor
        </span>
      </TooltipContent>
    </Tooltip>
    <Tip label="Kernel" :detail="kernelDetail" side="bottom">
      <button
        type="button"
        :class="[button, 'ui:font-mono ui:font-normal']"
        data-anchor="restart-button"
        data-tool="kernel"
        data-testid="toolbar-kernel"
        aria-haspopup="menu"
        :aria-expanded="props.model.restartOpen"
        :aria-label="`Kernel: ${kernelLabel}`"
        :tabindex="tabindex('kernel')"
        @click="run('ui.restartMenu.open', { from: 'button' })"
      >
        <span
          aria-hidden="true"
          :class="['ui:shrink-0 ui:rounded-[1em] ui:block-2 ui:inline-2', dot]"
        />
        {{ node }}
      </button>
    </Tip>
    <!-- every item in each of its forms, laid out and never seen, so the fit knows each width before it draws -->
    <div
      aria-hidden="true"
      inert
      class="ui:pointer-events-none ui:invisible ui:absolute ui:inset-0 ui:overflow-clip"
    >
      <div ref="ruler" class="ui:flex ui:flex-col ui:items-start">
        <template v-for="tool in tools" :key="tool.key">
          <ToolbarButton :tool="tool" form="label" :data-measure="`${tool.key}:label`" />
          <ToolbarButton :tool="tool" form="icon" :data-measure="`${tool.key}:icon`" />
        </template>
        <button type="button" :class="button" data-measure="plus">
          <Plus :class="icon" aria-hidden="true" />
        </button>
        <span :class="rule" data-measure="rule" />
      </div>
    </div>
  </div>
</template>
