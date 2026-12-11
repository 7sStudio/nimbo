<!-- The output's header: one quiet line in words, always visible: what the result is called, then
its kind, count and size (`Balance` `object, 6 keys, 1.2 KB`), "truncated" and "not transferable" said in the same words,
no pill and no rule under it; then the tools, shown on hover or focus: find, query, expand / collapse all, stream and
error toggles, copy, export, fit, full screen (the last two not in full screen itself); and at the right end the view
switch (Tree, Grid, Raw), always there when there is a choice. As the output narrows, the summary keeps its name and
first part (kind or count) whole while find's field gives up its width down to its least, then the tools that mean
least (query, expand and collapse all, fit) give way, early while find is open; in an output under 34rem (40rem with
find open) the summary takes the first row whole, so its name is never cut for the tools, and the rest wraps under
it. Double-clicking the header toggles the height cap. -->
<script setup lang="ts">
import type { SwitchView } from "../model/detect.js";
import { computed } from "vue";

import { primitiveNames, summaryParts, summaryText } from "../model/summary.js";
import IconButton from "./IconButton.vue";
import Segments from "./Segments.vue";
import type { ToolbarState } from "./useChrome.js";

const props = defineProps<{ readonly state: ToolbarState }>();
const view = defineModel<SwitchView>("view", { required: true });
const chart = defineModel<boolean>("chart", { default: false });
const wrap = defineModel<boolean>("wrap", { default: true });
const times = defineModel<boolean>("times", { default: false });
const raw = defineModel<boolean>("raw", { default: false });
const emit = defineEmits<{
  action: [name: "find" | "query" | "expand" | "collapse" | "fit" | "fullscreen"];
}>();
const partList = computed(() =>
  [summaryParts(props.state.summary), ...(props.state.notTransferable ? ["not transferable"] : [])]
    .filter((part) => part !== "")
    .join(", ")
    .split(", "),
);
const parts = computed(() => partList.value.join(", "));
/** The first part after the name (its kind or count) holds its room; the rest gives way. */
const firstPart = computed(() => partList.value[0] ?? "");
const restParts = computed(() =>
  partList.value.length > 1 ? `, ${partList.value.slice(1).join(", ")}` : "",
);
/** The width under which the summary takes the first row whole and the tools that mean least give way: wider while
 * find's field is open, which needs its room in the row. */
const stacked = computed(() =>
  props.state.find
    ? {
        summary: "ov:@max-[40rem]:min-inline-0 ov:@max-[40rem]:basis-full",
        tools: "ov:@max-[40rem]:opacity-100",
        minor: "ov:@max-[52rem]:hidden",
      }
    : {
        summary: "ov:@max-[34rem]:min-inline-0 ov:@max-[34rem]:basis-full",
        tools: "ov:@max-[34rem]:opacity-100",
        minor: "ov:@max-[34rem]:hidden",
      },
);
/** A bare primitive (`number`, `boolean`…) needs no caption above its value, as in Jupyter's Out: the value says it, and the toolbar floats at the output's top end instead of taking a row. */
const bare = computed(() => parts.value === "" && primitiveNames.has(props.state.summary.name));
/** The whole line, the summary's tooltip when its words are cut. */
const line = computed(() =>
  [
    summaryText(props.state.summary),
    ...(props.state.notTransferable ? ["not transferable"] : []),
  ].join(", "),
);
const labels: Readonly<Record<SwitchView, string>> = {
  tree: "Tree",
  grid: "Grid",
  raw: "Raw",
};
</script>

<template>
  <div
    data-part="toolbar"
    class="ov:flex ov:min-block-7 ov:flex-wrap ov:items-center ov:gap-x-3 ov:gap-y-0.5 ov:px-2 ov:py-0.5 ov:text-meta ov:text-fg-2"
    :class="bare ? 'ov:absolute ov:inset-bs-0 ov:end-0' : ''"
    :data-bare="bare ? '' : undefined"
    @dblclick.self="emit('action', 'fit')"
  >
    <!-- the name and the first part keep their place and the words after them give way first: they ellipsize, the
    whole line in the title; the rest is contained, so the summary's least width is the name and first part alone -->
    <span
      data-part="summary"
      class="ov:flex ov:flex-1 ov:items-baseline ov:gap-3 ov:whitespace-nowrap"
      :class="stacked.summary"
      :title="line"
      @dblclick="emit('action', 'fit')"
    >
      <span
        v-if="!bare"
        data-part="summary-name"
        class="ov:shrink-0 ov:overflow-clip ov:font-mono ov:text-small ov:font-medium ov:text-ellipsis ov:text-fg ov:max-inline-[70%]"
        >{{ state.summary.name }}</span
      >
      <span
        v-if="parts !== ''"
        data-part="summary-parts"
        class="ov:flex ov:flex-1 ov:items-baseline"
        ><span class="ov:shrink-0">{{ firstPart }}</span
        ><span
          v-if="restParts !== ''"
          class="ov:flex-1 ov:overflow-clip ov:text-ellipsis ov:min-inline-0 ov:[contain:inline-size]"
          >{{ restParts }}</span
        ></span
      >
    </span>
    <slot />
    <!-- the tools show on hover or a keyboard focus inside the output (focus-visible) and stay in the
    tab order; always in full screen, on a screen without hover, and in a stacked header (under 34rem), where they
    wrap under the summary and hidden would leave its row blank -->
    <span
      data-part="tools"
      class="ov:inline-flex ov:flex-wrap ov:items-center ov:gap-0.5 ov:opacity-0 ov:group-has-focus-visible/output:opacity-100 ov:group-hover/output:opacity-100 ov:in-data-[part=dialog]:opacity-100 ov:[@media(hover:none)]:opacity-100"
      :class="stacked.tools"
    >
      <template v-if="state.shown === 'tree' || state.shown === 'grid'">
        <IconButton
          label="Find"
          icon="search"
          shortcut="⌘F"
          :pressed="state.find"
          @click="emit('action', 'find')"
        />
        <IconButton
          v-if="state.query !== undefined"
          label="Query"
          icon="filter"
          shortcut="⌘⇧F"
          :pressed="state.query"
          :class="stacked.minor"
          @click="emit('action', 'query')"
        />
      </template>
      <template v-if="state.shown === 'tree'">
        <IconButton
          label="Expand All"
          icon="expandAll"
          :class="stacked.minor"
          @click="emit('action', 'expand')"
        />
        <IconButton
          label="Collapse All"
          icon="collapseAll"
          :class="stacked.minor"
          @click="emit('action', 'collapse')"
        />
      </template>
      <template v-if="state.shown === 'stream'">
        <IconButton label="Wrap Lines" icon="wrap" :pressed="wrap" @click="wrap = !wrap" />
        <IconButton
          v-if="state.timestamps"
          label="Timestamps"
          icon="clock"
          :pressed="times"
          @click="times = !times"
        />
      </template>
      <IconButton
        v-if="state.shown === 'error'"
        label="Raw Stack"
        icon="code"
        :pressed="raw"
        @click="raw = !raw"
      />
      <slot name="menus" />
      <template v-if="!state.nested">
        <IconButton
          :label="state.fit ? 'Cap the Height' : 'Fit to Content'"
          icon="fit"
          :pressed="state.fit"
          :class="stacked.minor"
          @click="emit('action', 'fit')"
        />
        <IconButton
          label="Full Screen"
          icon="maximize"
          shortcut="⌘⇧O"
          @click="emit('action', 'fullscreen')"
        />
      </template>
    </span>
    <button
      v-if="state.chartable"
      type="button"
      data-part="view-chart"
      :aria-pressed="chart"
      :data-state="chart ? 'on' : 'off'"
      class="ov:cursor-pointer ov:rounded-box ov:border ov:border-border ov:bg-surface-3 ov:px-1.75 ov:py-0.25 ov:font-inherit ov:text-meta ov:text-fg-2 ov:hover:text-fg ov:data-[state=on]:border-border-2 ov:data-[state=on]:bg-surface ov:data-[state=on]:font-medium ov:data-[state=on]:text-fg"
      @click="chart = !chart"
    >
      Chart
    </button>
    <Segments
      v-if="state.views.length > 1"
      v-model="view"
      :inactive="chart"
      label="View"
      :options="state.views.map((value) => ({ value, label: labels[value] }))"
      @select="chart = false"
    />
  </div>
</template>
