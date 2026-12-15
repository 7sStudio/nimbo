<!-- The Raw view (Tree / Grid / Raw): the value's pretty JSON highlighted, or the kernel's repr as text; read-only,
virtualized line-by-line with TanStack Virtual, and cut at 256 KB with the size of what is left (copy and export give it all). -->
<script setup lang="ts">
import { computed, ref, toRef } from "vue";

import { thousands } from "../model/preview.js";
import { sliceUtf16 } from "../model/rawJson.js";
import { viewScroller } from "./classes/scroller.js";
import { tokenColor } from "./classes/tokens.js";
import { rawLimit, rawLines } from "./rawView.js";
import { useVirtualRows } from "./useVirtualRows.js";

const props = defineProps<{
  readonly text: string;
  readonly json: boolean;
  readonly label: string;
  readonly maxHeight?: number | undefined;
  readonly truncated?: boolean | undefined;
}>();

const lines = computed(() => rawLines(props.text, props.json));
const rest = computed(() => {
  if (props.text.length <= rawLimit) return 0;
  return props.text.length - sliceUtf16(props.text, rawLimit).length;
});
const scroller = ref<HTMLElement | null>(null);
const virtual = useVirtualRows({
  count: computed(() => lines.value.length),
  scroller,
  maxHeight: toRef(props, "maxHeight"),
  room: 0.25,
});
const visible = computed(() =>
  virtual.items.value.flatMap(({ index, start }) => {
    const line = lines.value[index];
    return line ? [{ index, start, line }] : [];
  }),
);
</script>

<template>
  <pre
    ref="scroller"
    data-part="raw"
    :class="viewScroller"
    class="ov:m-0 ov:whitespace-pre"
    tabindex="0"
    :aria-label="label"
    :data-capped="maxHeight === undefined ? undefined : ''"
    :style="maxHeight === undefined ? undefined : { '--max-height': `${maxHeight}px` }"
  ><div
    data-part="raw-body"
    class="ov:relative ov:block-(--raw-size) ov:min-inline-full"
    :style="{ '--raw-size': `${virtual.totalSize.value}px` }"
  ><div
    v-for="{ start, line } in visible"
    :key="line.start"
    data-part="raw-line"
    class="ov:absolute ov:inset-bs-0 ov:inset-s-0 ov:block-5 ov:min-inline-full ov:translate-y-(--row-y) ov:px-2 ov:whitespace-pre"
    :style="{ '--row-y': `${start}px` }"
  ><span v-for="token in line.tokens" :key="token.start" :data-token="token.kind" :class="tokenColor[token.kind]">{{ token.text }}</span></div></div></pre>
  <p
    v-if="rest > 0 || truncated"
    data-part="raw-rest"
    class="ov:m-0 ov:px-2 ov:py-1 ov:text-meta ov:text-fg-2"
  >
    <template v-if="rest > 0">
      {{ thousands(rest) }} more characters not shown, copy or export to get all of it
    </template>
    <template v-else> More characters not shown, copy or export to get all of it </template>
  </p>
</template>
