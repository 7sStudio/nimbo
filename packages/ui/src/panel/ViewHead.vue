<!-- ViewHead: the first row of a side view, of the inspector or of the bottom panel: its title (the heading the region is named by), the view's own controls, and the icon that hides the region (its key in the tooltip), as VS Code puts it on the panel itself. -->
<script setup lang="ts">
import { PanelBottomClose, PanelLeftClose, PanelRightClose } from "@lucide/vue";

import RegionHead from "../app/RegionHead.vue";
import { useDispatcher } from "../commands/dispatch";
import { keysFor, keyWords } from "../keyboard/keymap";
import { isMac } from "../keyboard/modes";
import type { Region } from "../store/layout";

const props = defineProps<{
  /** The heading's id, which the region's aria-labelledby names. */
  id: string;
  title: string;
  region: Region;
  /** The title is for a screen reader alone: the region's own controls (the bottom panel's tabs) say what it is. */
  quiet?: boolean;
}>();
const dispatcher = useDispatcher();
const hides = {
  side: { command: "ui.panel.close", keysOf: "ui.panel.toggle", icon: PanelLeftClose },
  inspector: {
    command: "ui.inspector.toggle",
    keysOf: "ui.inspector.toggle",
    icon: PanelRightClose,
  },
  bottom: { command: "ui.bottom.toggle", keysOf: "ui.bottom.toggle", icon: PanelBottomClose },
} as const;
const mac = isMac(navigator.userAgent);
const keys = () => {
  const bound = keysFor(hides[props.region].keysOf);
  return bound === undefined ? undefined : keyWords(bound, mac);
};
/** Hides the region and gives the focus to the control that shows it again, never to <body>; the hidden inspector's
 * rail is a chunk of its own, so the focus waits a few frames for it. */
async function hide(): Promise<void> {
  await dispatcher.dispatch(hides[props.region].command);
  for (let frame = 0; frame < 30; frame += 1) {
    const target = document.querySelector<HTMLElement>(`[data-switch="${props.region}"]`);
    if (target !== null) {
      target.focus();
      return;
    }
    await new Promise((done) => requestAnimationFrame(done));
  }
}
</script>

<template>
  <RegionHead
    :id="props.id"
    :title="props.title"
    :region="props.region"
    :hide-icon="hides[props.region].icon"
    :hide-keys="keys()"
    :quiet="props.quiet"
    @hide="hide"
  >
    <slot />
  </RegionHead>
</template>
