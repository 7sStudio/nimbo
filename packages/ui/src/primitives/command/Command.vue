<!-- Command: the command palette root (Reka ListboxRoot) that filters its items by the search text; shadcn-vue copy on our tokens. -->
<script setup lang="ts">
import type { ListboxRootEmits, ListboxRootProps } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { reactiveOmit } from "@vueuse/core";
import { ListboxRoot, useFilter, useForwardPropsEmits } from "reka-ui";
import { reactive, ref, watch } from "vue";
import { cn } from "../cn";
import { provideCommandContext } from "./context";

const props = withDefaults(defineProps<ListboxRootProps & { class?: HTMLAttributes["class"] }>(), {
  modelValue: "",
  highlightOnHover: true,
});

const emits = defineEmits<ListboxRootEmits>();

const delegatedProps = reactiveOmit(props, "class", "highlightOnHover");

const forwarded = useForwardPropsEmits(delegatedProps, emits);

const root = ref<{ highlightedElement: HTMLElement | null; highlightFirstItem: () => void } | null>(
  null,
);
let highlighted: HTMLElement | null = null;
let pointer: { x: number; y: number } | null = null;

/** The browser sends boundary events, and some send pointermoves, when the rows re-filter under a pointer that
 * stays put; only a pointer at a new place may take the highlight, as in VS Code's quick pick. */
function hoverMoved(event: PointerEvent): boolean {
  const last = pointer;
  pointer = { x: event.screenX, y: event.screenY };
  if (!props.highlightOnHover) return false;
  if (last === null) return event.movementX !== 0 || event.movementY !== 0;
  return Math.abs(last.x - event.screenX) >= 0.5 || Math.abs(last.y - event.screenY) >= 0.5;
}

function onHighlight(payload: { ref: HTMLElement } | undefined): void {
  highlighted = payload?.ref ?? null;
}

/** Reka drops the highlight when the pointer leaves the list, which a list shrinking under a still pointer also
 * does: Enter would then run nothing. The highlight stays, as the keyboard left it. */
function onLeave(event: Event): void {
  if (event.type !== "pointerleave" || root.value === null) return;
  if (highlighted?.isConnected === true) root.value.highlightedElement = highlighted;
  else root.value.highlightFirstItem();
}

/** Highlights `element` (a row the caller picks as it opens: the current one), else the first row that can be
 * chosen; Enter then runs it, as in VS Code's quick pick. */
function highlight(element?: Element | null): void {
  if (root.value === null) return;
  if (element instanceof HTMLElement && element.dataset.disabled === undefined) {
    root.value.highlightedElement = element;
    element.scrollIntoView({ block: "nearest" });
  } else root.value.highlightFirstItem();
}
defineExpose({ highlight });

const allItems = ref<Map<string, string>>(new Map());
const allGroups = ref<Map<string, Set<string>>>(new Map());

const { contains } = useFilter({ sensitivity: "base" });
const filterState = reactive({
  search: "",
  filtered: {
    /** The count of all visible items. */
    count: 0,
    /** Map from visible item id to its search score. */
    items: new Map<string, number>(),
    /** Set of groups with at least one visible item. */
    groups: new Set<string>(),
  },
});

function filterItems() {
  if (!filterState.search) {
    filterState.filtered.count = allItems.value.size;
    // Do nothing, each item will know to show itself because search is empty
    return;
  }

  // Reset the groups
  filterState.filtered.groups = new Set();
  let itemCount = 0;

  // Check which items should be included
  for (const [id, value] of allItems.value) {
    const score = contains(value, filterState.search);
    filterState.filtered.items.set(id, score ? 1 : 0);
    if (score) itemCount++;
  }

  // Check which groups have at least 1 item shown
  for (const [groupId, group] of allGroups.value) {
    for (const itemId of group) {
      if ((filterState.filtered.items.get(itemId) ?? 0) > 0) {
        filterState.filtered.groups.add(groupId);
        break;
      }
    }
  }

  filterState.filtered.count = itemCount;
}

watch(
  () => filterState.search,
  () => {
    filterItems();
  },
);

provideCommandContext({
  allItems,
  allGroups,
  filterState,
  hoverMoved,
});
</script>

<template>
  <ListboxRoot
    ref="root"
    data-slot="command"
    v-bind="forwarded"
    :highlight-on-hover="false"
    :class="
      cn(
        'ui:flex ui:flex-col ui:overflow-clip ui:rounded-control ui:bg-bg ui:text-fg ui:block-full ui:inline-full',
        props.class,
      )
    "
    @highlight="onHighlight"
    @leave="onLeave"
  >
    <slot />
  </ListboxRoot>
</template>
