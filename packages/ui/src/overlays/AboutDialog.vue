<!-- AboutDialog: Help > About: product, version, commit, date, API version, Node versions, platform, and Copy. -->
<script setup lang="ts">
import type { About } from "@jsnb/core";
import { computed, onMounted, ref } from "vue";

import Button from "../primitives/button/Button.vue";
import { copyText } from "../store/clipboard";
import type { Overlay } from "../store/overlay";
import { useSessionStore } from "../store/socket";
import { useUiStore } from "../store/ui";
import OverlayDialog from "./OverlayDialog.vue";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "about" }> }>();
const ui = useUiStore();
const session = useSessionStore();
const about = ref<About | null>(null);

onMounted(() => {
  const current = session.current;
  if (current === null) return;
  void current.client.app
    .about()
    .then((info) => {
      about.value = info;
    })
    .catch(() => undefined);
});

const day = (iso: string) => (iso === "" ? "" : iso.slice(0, 10));

const rows = computed((): readonly (readonly [string, string])[] => {
  const info = about.value;
  if (info === null) return [];
  return [
    ["Version", info.version],
    ...(info.commit === "" ? [] : [["Commit", info.commit] as const]),
    ...(info.date === "" ? [] : [["Date", day(info.date)] as const]),
    ["API", String(info.apiVersion)],
    ["Node", info.node.daemon],
    ["Kernels' Node", info.node.kernels],
    ["Platform", `${info.platform} (${info.os})`],
  ];
});

function copy(): void {
  const info = about.value;
  if (info === null) return;
  const text = [
    `${info.product} ${info.version}`,
    ...rows.value.slice(1).map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
  void copyText(ui, text, "the details");
}
const close = () => {
  ui.overlay = null;
};
</script>

<template>
  <OverlayDialog
    :overlay="props.overlay"
    title="nimbo"
    width="ui:max-inline-[min(34rem,calc(100%-2rem))]"
    closable
  >
    <dl
      data-testid="about"
      class="ui:m-0 ui:grid ui:grid-cols-[max-content_minmax(0,1fr)] ui:gap-x-4 ui:gap-y-1 ui:text-small"
    >
      <template v-for="[name, value] in rows" :key="name">
        <dt class="ui:text-muted">{{ name }}</dt>
        <dd class="ui:m-0 ui:break-words ui:select-text" :data-row="name">{{ value }}</dd>
      </template>
    </dl>
    <template #footer>
      <Button data-testid="about-copy" @click="copy">Copy</Button>
      <Button variant="primary" data-autofocus @click="close">OK</Button>
    </template>
  </OverlayDialog>
</template>
