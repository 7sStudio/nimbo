<!-- display.chart: renders application/vnd.jsnb.chart+json via interactive Apache ECharts (lazy-loaded). -->
<script setup lang="ts">
import { computed } from "vue";

import { parseChartPayload } from "../model/chartSpec.js";
import type { ViewInput } from "../model/output.js";
import ChartView from "../vue/ChartView.vue";

const props = defineProps<{ readonly output: ViewInput }>();

const payload = computed(() =>
  props.output.kind === "display" ? parseChartPayload(props.output.data) : undefined,
);
</script>

<template>
  <ChartView v-if="payload !== undefined" :payload="payload" />
  <pre
    v-else-if="output.kind === 'display'"
    data-part="chart-error"
    class="ov:m-0 ov:px-2 ov:py-1 ov:font-mono ov:text-small ov:text-err"
  >
Invalid chart payload</pre>
</template>
