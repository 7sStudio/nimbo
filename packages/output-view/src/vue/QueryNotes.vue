<!-- The lines under the query bar: the elapsed time of a running query, the error with its position underlined,
and a JSONPath selection copied or exported as a list. -->
<script setup lang="ts">
import type { Path } from "@jsnb/core";
import { computed } from "vue";

import { exportSelection } from "../model/export.js";
import { downloadFile } from "./clipboard.js";
import { placeOf, useViewer } from "./context.js";
import type { QueryBar } from "./useQueryBar.js";
import TextButton from "./TextButton.vue";

const props = defineProps<{
  readonly bar: QueryBar;
  readonly json: unknown;
}>();
const viewer = useViewer();
const state = computed(() => props.bar.state.value);
const error = computed(() => state.value.error);
const result = computed(() => state.value.result);
const query = computed(() => (state.value.mode === "filter" ? "" : state.value.text));
const at = computed(() => error.value?.position);
const paths = computed((): readonly Path[] => result.value?.paths ?? []);

function exportList(format: "json" | "ndjson"): void {
  const exported = exportSelection(
    props.json,
    paths.value,
    format,
    placeOf(viewer, props.json).root,
  );
  if (format === "json") void viewer.copy("selection", exported.text.trimEnd());
  else downloadFile(`selection.${exported.extension}`, exported.text, exported.mime);
}
/** A line under the bar: 12 px in the secondary color. */
const note = "ov:m-0 ov:text-small ov:text-fg-2";
</script>

<template>
  <p v-if="state.status === 'running'" data-part="query-note" :class="note" aria-live="polite">
    Running, {{ (bar.elapsed.value / 1000).toFixed(1) }} s
  </p>
  <p v-if="error" data-part="query-error" class="ov:m-0 ov:text-small ov:text-err" role="alert">
    {{ error.message
    }}<code
      v-if="at !== undefined && query !== ''"
      data-part="error-text"
      class="ov:block ov:font-mono ov:whitespace-pre ov:text-fg-2"
      >{{ query.slice(0, at)
      }}<mark
        data-part="error-at"
        class="ov:bg-err-soft ov:text-inherit ov:underline ov:decoration-err ov:decoration-wavy"
        >{{ query.slice(at, at + 1) || " " }}</mark
      >{{ query.slice(at + 1) }}</code
    >
  </p>
  <p v-if="paths.length > 0" data-part="query-note" :class="note">
    <TextButton @click="exportList('json')">Copy JSON</TextButton>
    <TextButton @click="exportList('ndjson')"> Export NDJSON </TextButton>
  </p>
</template>
