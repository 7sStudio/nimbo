<!-- TooltipContent: the tooltip rectangle in a portal; no arrow pointer. -->
<script setup lang="ts">
import type { TooltipContentEmits, TooltipContentProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import { TooltipContent, TooltipPortal, useForwardPropsEmits } from "reka-ui";
import { cn } from "../cn";
import { overlayHost } from "../overlay";

defineOptions({
  inheritAttrs: false,
});

const props = withDefaults(
  defineProps<TooltipContentProps & { class?: HTMLAttributes["class"] }>(),
  {
    sideOffset: 6,
    // kept off the window's edges rather than clipped there
    collisionPadding: 8,
  },
);

const emits = defineEmits<TooltipContentEmits>();

const delegatedProps = reactiveOmit(props, "class");
const forwarded = useForwardPropsEmits(delegatedProps, emits);
</script>

<template>
  <TooltipPortal :to="overlayHost">
    <TooltipContent
      data-slot="tooltip-content"
      v-bind="{ ...forwarded, ...$attrs }"
      :class="
        cn(
          'ui:z-(--nimbo-z-overlay) ui:rounded-control ui:bg-tip-bg ui:px-2.25 ui:py-1.25 ui:text-tiny ui:text-tip-fg ui:shadow-pop ui:inline-fit',
          props.class,
        )
      "
    >
      <slot />
    </TooltipContent>
  </TooltipPortal>
</template>
