<!-- Tip: the app's tooltip on any one element, the slot (a button, or an indicator made focusable with tabindex 0): its name, the shortcut beside it, and an optional dim second line. The element keeps its own aria-label; give it the same words. Inside a menu trigger it goes under it (DropdownMenuTrigger as-child, then Tip, then the button): the other way round the menu loses its anchor. -->
<script setup lang="ts">
import Kbd from "../kbd/Kbd.vue";
import Tooltip from "./Tooltip.vue";
import TooltipContent from "./TooltipContent.vue";
import TooltipTrigger from "./TooltipTrigger.vue";

const props = withDefaults(
  defineProps<{
    /** The name of the thing or its state, one to three words. */
    label: string;
    /** The shortcut in words (keysShown). */
    keys?: string | undefined;
    /** A few dim words under the name: why, when, from where. */
    detail?: string | undefined;
    side?: "top" | "bottom" | "left" | "right";
    /** No tooltip now (the element says it all in this state). */
    disabled?: boolean;
  }>(),
  { side: "top", keys: undefined, detail: undefined },
);
// the tooltip renders no element of its own: what a parent passes (a menu trigger's handlers and aria) goes on the slot
defineOptions({ inheritAttrs: false });
</script>

<template>
  <Tooltip :disabled="props.disabled">
    <TooltipTrigger as-child v-bind="$attrs">
      <slot />
    </TooltipTrigger>
    <TooltipContent :side="props.side" data-testid="tip">
      <span :class="props.detail ? 'ui:font-medium' : ''">{{ props.label }}</span>
      <Kbd v-if="props.keys">{{ props.keys }}</Kbd>
      <span v-if="props.detail" class="ui:block ui:text-pop-muted">{{ props.detail }}</span>
    </TooltipContent>
  </Tooltip>
</template>
