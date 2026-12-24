<!-- ResultFooter: the row under a long result. Capped, it says which lines are in view ("Lines 1–7 of 42") with icon buttons (and hover tooltips) for Pin to inspector (P), Expand and Fold; expanded, how many there are, with Pin to inspector and Cap height. Fold hides the result (O), as the cell menu's does. -->
<script setup lang="ts">
import { FoldVertical, Maximize2, Minimize2, Pin } from "@lucide/vue";
import { computed } from "vue";

import { keysShown } from "../keyboard/keymap";
import IconButton from "../primitives/icon-button/IconButton.vue";
import type { Lines } from "./resultLines";

const props = defineProps<{
  lines: Lines;
  /** The result shows all its lines (meta.outputHeight "fit"). */
  expanded: boolean;
  /** The cap is the page's seven lines, not a height the outputs.maxHeightPx setting chose. */
  sevenLines: boolean;
  mac: boolean;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
const pinKeys = computed(() => keysShown("ui.cell.pin", props.mac));
const foldKeys = computed(() => keysShown("ui.cell.toggleOutputs", props.mac));
const heightLabel = computed(() =>
  props.expanded ? (props.sevenLines ? "Cap at 7 lines" : "Cap the height") : "Expand",
);
</script>

<template>
  <div
    data-part="result-footer"
    class="ui:flex ui:items-center ui:gap-4 ui:text-tiny ui:text-muted ui:min-block-5.5"
  >
    <span data-testid="result-lines" class="ui:ellipsis ui:min-inline-0">
      <template v-if="props.expanded">{{ props.lines.total }} lines</template>
      <template v-else
        >Lines {{ props.lines.first }}–{{ props.lines.last }} of {{ props.lines.total }}</template
      >
    </span>
    <span class="ui:ms-auto ui:flex ui:shrink-0 ui:items-center ui:gap-1">
      <IconButton
        label="Pin to inspector"
        :keys="pinKeys"
        side="top"
        data-testid="pin-result"
        class="ui:block-6 ui:inline-6"
        @click="emit('command', 'ui.cell.pin')"
      >
        <Pin class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
      <IconButton
        :label="heightLabel"
        side="top"
        data-testid="result-height"
        class="ui:block-6 ui:inline-6"
        @click="
          emit('command', 'cell.update', {
            meta: { outputHeight: props.expanded ? 'capped' : 'fit' },
          })
        "
      >
        <Minimize2 v-if="props.expanded" class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        <Maximize2 v-else class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
      <IconButton
        v-if="!props.expanded"
        label="Fold Result"
        :keys="foldKeys"
        side="top"
        data-testid="fold-result"
        class="ui:block-6 ui:inline-6"
        @click="emit('command', 'ui.cell.toggleOutputs')"
      >
        <FoldVertical class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
    </span>
  </div>
</template>
