<!-- The find box (⌘F): the text, the counter, previous and next, the keys / values / both scope in full
screen, and close. ↩ and ⇧↩ step through the matches, Esc closes. In the header's row it counts at its least (the
field at 8rem) and grows to its whole width (11rem) as the row has room, sharing the room with the summary. -->
<script setup lang="ts">
import { onMounted, ref } from "vue";

import type { SearchScope } from "../model/search.js";
import IconButton from "./IconButton.vue";
import Segments from "./Segments.vue";
import { field } from "./classes/field.js";

defineProps<{
  readonly counter: string;
  readonly error?: string | undefined;
  /** Offers the keys / values / both scope (full screen). */
  readonly scopes?: boolean | undefined;
}>();
const text = defineModel<string>("text", { required: true });
const scope = defineModel<SearchScope>("scope", { default: "both" });
const emit = defineEmits<{ step: [direction: 1 | -1]; close: [] }>();
const input = ref<HTMLInputElement | null>(null);
const scopeOptions = (["keys", "values", "both"] as const).map((value) => ({
  value,
  label: value,
}));

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Enter") emit("step", event.shiftKey ? -1 : 1);
  else if (event.key === "Escape") emit("close");
  else return;
  event.preventDefault();
  event.stopPropagation();
}
onMounted(() => {
  input.value?.focus();
});
defineExpose({ focus: () => input.value?.select() });
</script>

<template>
  <div
    data-part="search"
    class="ov:flex ov:flex-1 ov:items-center ov:gap-1 ov:max-inline-[max-content]"
    role="search"
  >
    <!-- the counter sits in the field's end, in room the field always keeps, so neither the field nor its text moves
    as the count comes, grows or goes -->
    <span
      data-part="search-field"
      class="ov:relative ov:flex ov:min-inline-[8rem] ov:flex-[0_1_11rem] ov:items-center"
    >
      <input
        ref="input"
        v-model="text"
        type="text"
        data-part="search-input"
        :class="field"
        class="ov:inline-full ov:min-inline-0 ov:pe-18 ov:aria-invalid:border-err ov:aria-invalid:outline-err"
        placeholder="Find"
        aria-label="Find in output"
        spellcheck="false"
        :aria-invalid="error === undefined ? undefined : true"
        :title="error"
        @keydown="onKeydown"
      />
      <span
        data-part="count"
        class="ov:pointer-events-none ov:absolute ov:inset-e-1.5 ov:inline-16 ov:overflow-clip ov:text-end ov:font-sans ov:text-meta ov:whitespace-nowrap ov:text-muted ov:tabular-nums"
        aria-live="polite"
        >{{ counter }}</span
      >
    </span>
    <Segments v-if="scopes" v-model="scope" label="Search In" :options="scopeOptions" />
    <IconButton label="Previous Match" icon="up" shortcut="⇧↩" @click="emit('step', -1)" />
    <IconButton label="Next Match" icon="down" shortcut="↩" @click="emit('step', 1)" />
    <IconButton label="Close Find" icon="close" shortcut="Esc" @click="emit('close')" />
  </div>
</template>
