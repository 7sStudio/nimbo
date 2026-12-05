<!-- ConfirmUpdate: Restart to Update while cells run, as VS Code asks before reloading with running tasks: Cancel keeps the runs (and has the focus first); Restart sends the restart again, forced. -->
<script setup lang="ts">
import Button from "../primitives/button/Button.vue";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import { useUpdateStore } from "../store/update";
import OverlayDialog from "./OverlayDialog.vue";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "confirmUpdate" }> }>();
const ui = useUiStore();
const update = useUpdateStore();
const cancel = () => {
  ui.overlay = null;
};
function restart(): void {
  ui.overlay = null;
  void update.restart(true);
}
</script>

<template>
  <OverlayDialog
    :overlay="props.overlay"
    title="Cells are running"
    role="alertdialog"
    description="Restart to Update anyway? The runs stop; the notebooks are saved."
  >
    <template #footer>
      <Button data-autofocus @click="cancel">Cancel</Button>
      <Button variant="danger" data-testid="confirm-update" @click="restart">Restart</Button>
    </template>
  </OverlayDialog>
</template>
