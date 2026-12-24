<!-- AboutDialog: Help > About / Check for Updates…: compact identity header, runtime metadata pills, inline update status with release notes & copyable upgrade command, and Copy. -->
<script setup lang="ts">
import type { About, InstallMethod } from "@jsnb/core";
import { Check, Copy, ExternalLink, LoaderCircle, RefreshCw } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import Button from "../primitives/button/Button.vue";
import Dialog from "../primitives/dialog/Dialog.vue";
import DialogContent from "../primitives/dialog/DialogContent.vue";
import DialogDescription from "../primitives/dialog/DialogDescription.vue";
import DialogFooter from "../primitives/dialog/DialogFooter.vue";
import DialogTitle from "../primitives/dialog/DialogTitle.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import { copyText } from "../store/clipboard";
import type { Overlay } from "../store/overlay";
import { useUiStore } from "../store/ui";
import { useUpdatesStore } from "../store/updates";
import { useWorkspaceStore } from "../store/workspace";
import { focusBack } from "./anchor";
import IconButton from "../primitives/icon-button/IconButton.vue";

const props = defineProps<{ overlay: Extract<Overlay, { kind: "about" }> }>();
const ui = useUiStore();
const workspace = useWorkspaceStore();
const updates = useUpdatesStore();
const about = ref<About | null>(null);
const copiedUpgrade = ref(false);
const opener = document.activeElement;
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const installLabels: Readonly<Record<InstallMethod, string>> = {
  homebrew: "Homebrew",
  pnpm: "pnpm",
  yarn: "yarn",
  bun: "bun",
  npm: "npm",
  source: "Source",
};

onMounted(() => {
  void workspace.readAbout().then((info) => {
    about.value = info;
  });
  if (props.overlay.checkUpdates === true) void updates.check(true);
});

onBeforeUnmount(() => {
  if (copyTimer !== null) clearTimeout(copyTimer);
});

const day = (iso: string) => (iso === "" ? "" : iso.slice(0, 10));

const installMethod = computed<InstallMethod | null>(
  () => about.value?.installMethod ?? updates.result?.installMethod ?? null,
);

const tags = computed<readonly { readonly key: string; readonly label: string }[]>(() => {
  const info = about.value;
  if (info === null) return [];
  const items: { readonly key: string; readonly label: string }[] = [
    { key: "node", label: `Node ${info.node.daemon}` },
  ];
  if (info.node.kernels !== "" && info.node.kernels !== info.node.daemon) {
    items.push({ key: "kernels", label: `Kernels ${info.node.kernels}` });
  }
  items.push(
    { key: "api", label: `API ${String(info.apiVersion)}` },
    { key: "platform", label: info.platform },
  );
  if (installMethod.value !== null) {
    items.push({ key: "install", label: installLabels[installMethod.value] });
  }
  if (info.commit !== "") {
    items.push({ key: "commit", label: info.commit.slice(0, 7) });
  }
  if (info.date !== "") {
    items.push({ key: "date", label: day(info.date) });
  }
  return items;
});

function copyDetails(): void {
  const info = about.value;
  if (info === null) return;
  const lines = [
    `${info.product} ${info.version}`,
    ...(info.commit === "" ? [] : [`Commit: ${info.commit}`]),
    ...(info.date === "" ? [] : [`Date: ${day(info.date)}`]),
    `API: ${String(info.apiVersion)}`,
    `Node: ${info.node.daemon}`,
    `Kernels' Node: ${info.node.kernels}`,
    `Platform: ${info.platform} (${info.os})`,
    ...(installMethod.value === null ? [] : [`Install: ${installLabels[installMethod.value]}`]),
  ];
  void copyText(ui, lines.join("\n"), "the details");
}

function copyUpgradeCommand(): void {
  const command = updates.result?.upgradeCommand;
  if (command === undefined || command === "") return;
  void copyText(ui, command, "the upgrade command");
  copiedUpgrade.value = true;
  if (copyTimer !== null) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copiedUpgrade.value = false;
    copyTimer = null;
  }, 1600);
}

const close = () => {
  if (ui.overlay === props.overlay) ui.overlay = null;
};

const onOpenChange = (open: boolean) => {
  if (!open) close();
};

function focusFirst(event: Event): void {
  const target = event.target instanceof Element ? event.target : null;
  const marked = target?.querySelector<HTMLElement>("[data-autofocus]");
  if (!marked) return;
  event.preventDefault();
  marked.focus();
}

function returnFocus(event: Event): void {
  event.preventDefault();
  focusBack(props.overlay, opener, ui.selected)?.focus({ preventScroll: true });
}
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogContent
      :show-close-button="true"
      data-overlay
      role="dialog"
      class="ui:gap-3.5 ui:p-5 ui:max-inline-[min(23rem,calc(100%-2rem))]"
      @open-auto-focus="focusFirst"
      @close-auto-focus="returnFocus"
    >
      <div data-testid="about" class="ui:flex ui:flex-col ui:gap-3.5 ui:min-inline-0">
        <div class="ui:flex ui:items-center ui:gap-3 ui:pe-6">
          <div
            aria-hidden="true"
            class="ui:inline-flex ui:shrink-0 ui:items-center ui:justify-center ui:rounded-control ui:bg-fill ui:text-[1rem] ui:font-semibold ui:text-fill-fg ui:block-9 ui:inline-9"
          >
            N
          </div>
          <div class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
            <div class="ui:flex ui:items-center ui:gap-2">
              <DialogTitle
                class="ui:m-0 ui:text-[1rem] ui:leading-tight ui:font-semibold ui:tracking-[-0.02em] ui:text-fg"
              >
                {{ about?.product ?? "nimbo" }}
              </DialogTitle>
              <span
                v-if="about !== null"
                data-part="about-version"
                class="ui:inline-flex ui:items-center ui:rounded-pill ui:bg-well ui:px-1.75 ui:py-0.5 ui:font-mono ui:text-meta ui:leading-none ui:font-medium ui:text-fg-2"
              >
                v{{ about.version }}
              </span>
            </div>
            <DialogDescription class="ui:m-0 ui:text-tiny ui:text-muted">
              Local TypeScript notebook
            </DialogDescription>
          </div>
        </div>

        <div v-if="tags.length > 0" data-part="about-tags" class="ui:flex ui:flex-wrap ui:gap-1.5">
          <span
            v-for="tag in tags"
            :key="tag.key"
            :data-tag="tag.key"
            class="ui:inline-flex ui:items-center ui:rounded-small ui:bg-surface-2 ui:px-1.75 ui:py-0.5 ui:font-mono ui:text-meta ui:text-fg-2 ui:select-text"
          >
            {{ tag.label }}
          </span>
        </div>

        <div data-part="about-updates" class="ui:border-bs ui:border-border ui:pbs-3">
          <div
            v-if="updates.checking"
            role="status"
            class="ui:flex ui:items-center ui:gap-2 ui:text-small ui:text-muted"
          >
            <LoaderCircle
              class="ui:shrink-0 ui:block-3.5 ui:inline-3.5 ui:motion-safe:animate-spin"
              aria-hidden="true"
            />
            <span>Checking for updates…</span>
          </div>

          <div
            v-else-if="updates.result?.status === 'available' && updates.result.latest !== null"
            class="ui:flex ui:flex-col ui:gap-2 ui:rounded-control ui:border ui:border-hot/35 ui:bg-sheet ui:p-2.5"
          >
            <div class="ui:flex ui:items-center ui:justify-between ui:gap-2">
              <span class="ui:text-small ui:font-medium ui:text-fg">
                v{{ updates.result.latest }} available
              </span>
              <a
                v-if="updates.result.releaseUrl !== null"
                :href="updates.result.releaseUrl"
                target="_blank"
                rel="noopener noreferrer"
                data-part="about-release-notes"
                class="ui:inline-flex ui:shrink-0 ui:items-center ui:gap-1 ui:text-tiny ui:font-medium ui:text-hot ui:no-underline ui:hover:underline"
              >
                <span>Release notes</span>
                <ExternalLink class="ui:block-3 ui:inline-3" aria-hidden="true" />
              </a>
            </div>
            <div
              class="ui:flex ui:items-center ui:justify-between ui:gap-2 ui:rounded-small ui:border ui:border-border ui:bg-surface-2 ui:py-1 ui:ps-2 ui:pe-1"
            >
              <code
                data-part="about-upgrade-command"
                class="ui:ellipsis ui:font-mono ui:text-tiny ui:text-fg ui:select-all ui:min-inline-0"
              >
                {{ updates.result.upgradeCommand }}
              </code>
              <Tip label="Copy upgrade command" side="top">
                <button
                  type="button"
                  data-testid="about-copy-upgrade"
                  aria-label="Copy upgrade command"
                  class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-small ui:border-0 ui:bg-transparent ui:p-0 ui:text-muted ui:block-5.5 ui:inline-5.5 ui:hover:bg-well ui:hover:text-fg"
                  @click="copyUpgradeCommand"
                >
                  <Check
                    v-if="copiedUpgrade"
                    class="ui:text-ok ui:block-3.5 ui:inline-3.5"
                    aria-hidden="true"
                  />
                  <Copy v-else class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                </button>
              </Tip>
            </div>
          </div>

          <div
            v-else-if="updates.result?.status === 'upToDate'"
            class="ui:flex ui:items-center ui:justify-between ui:gap-2"
          >
            <span class="ui:inline-flex ui:items-center ui:gap-1.5 ui:text-small ui:text-fg-2">
              <Check class="ui:shrink-0 ui:text-ok ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
              <span>You're up to date</span>
            </span>
            <IconButton
              label="Check Again"
              side="left"
              class="ui:block-6 ui:inline-6"
              data-testid="about-check-updates"
              @click="void updates.check(true)"
            >
              <RefreshCw class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </IconButton>
          </div>

          <div
            v-else-if="updates.result?.status === 'error'"
            class="ui:flex ui:items-center ui:justify-between ui:gap-2"
          >
            <span class="ui:text-tiny ui:text-muted ui:min-inline-0">
              {{ updates.result.error ?? "Could not check for updates." }}
            </span>
            <IconButton
              label="Retry"
              side="left"
              class="ui:block-6 ui:inline-6"
              data-testid="about-check-updates"
              @click="void updates.check(true)"
            >
              <RefreshCw class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </IconButton>
          </div>

          <div v-else class="ui:flex ui:items-center ui:justify-between ui:gap-2">
            <span class="ui:text-tiny ui:text-muted">
              {{
                updates.result?.status === "disabled"
                  ? "Automatic checks are off"
                  : "Check for newer releases"
              }}
            </span>
            <Button
              variant="outline"
              size="sm"
              data-testid="about-check-updates"
              @click="void updates.check(true)"
            >
              <RefreshCw class="ui:block-3 ui:inline-3" aria-hidden="true" />
              Check for Updates
            </Button>
          </div>
        </div>
      </div>

      <DialogFooter class="ui:pt-1">
        <Button data-testid="about-copy" @click="copyDetails"
          ><Copy class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />Copy</Button
        >
        <Button variant="primary" data-autofocus @click="close">OK</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
