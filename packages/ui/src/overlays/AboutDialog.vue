<!-- AboutDialog: Help > About, as VS Code's: the product and version, the commit and release date when the build stamps them, the API version, the Nodes of the daemon and of the kernels, the platform, the install and its folder, the signing keys the build trusts (or that it verifies nothing), the update's state with the key that signed it and the same button as the gear's item, the licence files the release ships, and Copy, which copies those details as text. -->
<script setup lang="ts">
import { computed, onMounted } from "vue";

import Button from "../primitives/button/Button.vue";
import { copyText } from "../store/clipboard";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import { updateAction, useUpdateStore } from "../store/update";
import { useDispatcher } from "../commands/dispatch";
import OverlayDialog from "./OverlayDialog.vue";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "about" }> }>();
const ui = useUiStore();
const update = useUpdateStore();
const dispatcher = useDispatcher();
onMounted(() => void update.loadAbout());

const installWords = {
  installer: "installer",
  homebrew: "Homebrew",
  tarball: "tarball",
  source: "source checkout",
} as const;

/** The update's state in a few words, the version it is about when there is one. */
const updateWords = computed(() => {
  const state = update.status?.update;
  if (state === undefined) return "";
  const signed =
    "signedBy" in state && typeof state.signedBy === "string"
      ? `, signed by key ${state.signedBy}`
      : "";
  switch (state.state) {
    case "idle":
      return "Up to date";
    case "checking":
      return "Checking…";
    case "available":
      return `${state.version} available${signed}`;
    case "downloading":
      return `Downloading ${state.version}${signed}`;
    case "installing":
      return `Installing ${state.version}${signed}`;
    case "ready":
      return `${state.version} ready to restart${signed}`;
    case "restarting":
      return `Restarting on ${state.version}`;
    case "failed":
      return state.refused === true ? `Refused: ${state.reason}` : state.reason;
    case "disabled":
      return state.reason;
    case "notApplicable":
      return state.command === ""
        ? state.reason
        : `${state.reason.replace(/\.$/u, "")}: ${state.command}`;
  }
});

const day = (iso: string) => (iso === "" ? "" : iso.slice(0, 10));

const rows = computed((): readonly (readonly [string, string])[] => {
  const about = update.about;
  if (about === null) return [];
  return [
    ["Version", about.version],
    ...(about.commit === "" ? [] : [["Commit", about.commit] as const]),
    ...(about.date === "" ? [] : [["Date", day(about.date)] as const]),
    ["API", String(about.apiVersion)],
    ["Node", about.node.daemon],
    ["Kernels' Node", about.node.kernels],
    ["Platform", `${about.platform} (${about.os})`],
    ["Install", installWords[about.install.kind]],
    ["Location", about.install.location],
    [
      "Signatures",
      about.signing.keys.length === 0
        ? "Verifies nothing: this build trusts no signing key"
        : `Key ${about.signing.keys.join(" or ")}`,
    ],
    ...(update.status?.updatedFrom === undefined
      ? []
      : [["Updated from", update.status.updatedFrom] as const]),
    ...(updateWords.value === "" ? [] : [["Update", updateWords.value] as const]),
  ];
});

const action = computed(() => updateAction(update.status));
const notes = computed(() => {
  const state = update.status?.update;
  return state !== undefined && "notes" in state ? state.notes : undefined;
});

function copy(): void {
  const about = update.about;
  if (about === null) return;
  const text = [
    `${about.product} ${about.version}`,
    ...rows.value.slice(1).map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
  void copyText(ui, text, "the details");
}
function run(): void {
  void dispatcher.dispatch("ui.update.next");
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
    <p
      v-if="(update.about?.notices.length ?? 0) > 0 || notes"
      class="ui:m-0 ui:flex ui:flex-wrap ui:gap-x-3 ui:text-small"
    >
      <a
        v-for="notice in update.about?.notices ?? []"
        :key="notice.name"
        :href="notice.path"
        target="_blank"
        rel="noopener"
        class="ui:text-accent-text ui:underline ui:underline-offset-[0.2em]"
        >{{ notice.name }}</a
      >
      <a
        v-if="notes"
        :href="notes"
        target="_blank"
        rel="noopener"
        class="ui:text-accent-text ui:underline ui:underline-offset-[0.2em]"
        >Release Notes</a
      >
    </p>
    <template #footer>
      <Button
        v-if="action !== null"
        data-testid="about-update"
        :disabled="action.command === null"
        @click="run"
        >{{ action.label }}</Button
      >
      <Button data-testid="about-copy" @click="copy">Copy</Button>
      <Button variant="primary" data-autofocus @click="close">OK</Button>
    </template>
  </OverlayDialog>
</template>
