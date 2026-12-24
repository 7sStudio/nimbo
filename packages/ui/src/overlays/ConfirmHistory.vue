<!-- ConfirmHistory: asks before earlier versions are erased, which nothing brings back: a notebook's whole history, or a deleted notebook kept in it. Cancel has the focus first; the action sends the command again, answered. -->
<script setup lang="ts">
import { computed } from "vue";

import { consent } from "../commands/consent";
import { useDispatcher } from "../commands/dispatch";
import Button from "../primitives/button/Button.vue";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import OverlayDialog from "./OverlayDialog.vue";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "confirmHistory" }> }>();
const dispatcher = useDispatcher();
const ui = useUiStore();
const words = computed(() =>
  props.overlay.id === undefined
    ? {
        title: `Clear the history of ${props.overlay.path}?`,
        description:
          "Its earlier versions and deleted cells are erased. The notebook stays as it is. This cannot be undone.",
        button: "Clear History",
      }
    : {
        title: `Erase ${props.overlay.path}?`,
        description: "It can no longer be restored. This cannot be undone.",
        button: "Erase",
      },
);
function confirm(): void {
  const { id } = props.overlay;
  ui.overlay = null;
  if (id === undefined) void dispatcher.dispatch("ui.history.clear", { consent: consent() });
  else void dispatcher.dispatch("ui.home.forget", { ...props.overlay, consent: consent() });
}
</script>

<template>
  <OverlayDialog
    :overlay="props.overlay"
    :title="words.title"
    role="alertdialog"
    :description="words.description"
  >
    <template #footer>
      <Button @click="ui.overlay = null">Cancel</Button>
      <Button variant="danger" data-testid="confirm-history" @click="confirm">{{
        words.button
      }}</Button>
    </template>
  </OverlayDialog>
</template>
