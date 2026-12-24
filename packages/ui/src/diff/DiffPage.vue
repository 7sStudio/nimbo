<!-- DiffPage: compare view for on-disk conflicts (`notebook.compareDisk`), read-only Git diffs (`git.diff` against HEAD or local branches) and local history (`history.diff`: a version against the one before it or the notebook now, with Restore for the notebook or one cell). -->
<script setup lang="ts">
import type { SocketClient } from "@jsnb/client";
import type { DiffRow, GitDiff } from "@jsnb/core";
import { isNotebookFile } from "@jsnb/core";
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  GitBranch,
  GitCompare,
  History,
  Rows2,
  Undo2,
} from "@lucide/vue";
import { computed, ref, shallowRef, watch } from "vue";

import PageTab from "../app/PageTab.vue";
import { useDispatcher } from "../commands/dispatch";
import { fastScrollIntoView } from "../composables/fastScroll";
import { authorWords, clockOf, dayOf, versionWords } from "../panel/historyWords";
import IconButton from "../primitives/icon-button/IconButton.vue";
import { useGitStore } from "../store/git";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useSessionStore } from "../store/socket";
import { useUiStore } from "../store/ui";
import type { ChunkAction } from "./chunkActions";
import DiffGear from "./DiffGear.vue";
import NotebookDiffView from "./NotebookDiffView.vue";
import TextDiff from "./TextDiff.vue";
import { languageOfPath } from "./mergeSetup";

const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
const ui = useUiStore();
const session = useSessionStore();
const book = useNotebookStore();
const settings = useSettingsStore();
const git = useGitStore();

type DiskAnswer = Awaited<ReturnType<SocketClient["notebook"]["compareDisk"]>>;
const answer = shallowRef<DiskAnswer | null>(null);
const gitAnswer = shallowRef<GitDiff | null>(null);
type HistoryAnswer = Awaited<ReturnType<SocketClient["history"]["diff"]>>;
const versionAnswer = shallowRef<HistoryAnswer | null>(null);
const dispatcher = useDispatcher();
const failed = ref(false);
const version = ref(0);
const target = computed(() => ui.diff);
const isGit = computed(() => target.value?.kind === "git");
const isHistory = computed(() => target.value?.kind === "history");
const against = computed(() => target.value?.against ?? "previous");
const activeRef = computed(() => target.value?.ref ?? "HEAD");
const sideBySide = computed(() => settings.valueOf("diffEditor.renderSideBySide") !== false);

const refChoices = computed<readonly string[]>(() => {
  const seen = new Set<string>(["HEAD"]);
  const list = ["HEAD"];
  for (const branch of git.info?.branches ?? []) {
    if (!seen.has(branch)) {
      seen.add(branch);
      list.push(branch);
    }
  }
  const current = activeRef.value;
  if (!seen.has(current)) list.push(current);
  return list;
});

let asked = 0;
async function load(): Promise<void> {
  const now = target.value;
  if (now === null) return;
  const mine = (asked += 1);
  if (now.kind === "history" && now.version !== undefined) {
    const got = await session
      .session()
      .client.history.diff({
        notebook: now.path,
        version: now.version,
        against: now.against ?? "previous",
        content: true,
        ...(now.cell === undefined ? {} : { cell: now.cell }),
      })
      .catch(() => undefined);
    if (mine !== asked) return;
    failed.value = got === undefined;
    answer.value = null;
    gitAnswer.value = null;
    versionAnswer.value = got ?? null;
    return;
  }
  versionAnswer.value = null;
  if (now.kind === "git") {
    const refName = now.ref ?? "HEAD";
    if (git.info === null) void git.refresh(now.path);
    const got = await session
      .session()
      .client.git.diff({ notebook: now.path, ref: refName })
      .catch(() => undefined);
    if (mine !== asked) return;
    failed.value = got === undefined;
    const prev = gitAnswer.value;
    if (
      got !== undefined &&
      (prev?.before !== got.before || prev.after !== got.after || prev.ref !== got.ref)
    ) {
      version.value += 1;
    }
    answer.value = null;
    gitAnswer.value = got ?? null;
    return;
  }

  const got = await session
    .session()
    .client.notebook.compareDisk({ notebook: now.path, content: true })
    .catch(() => undefined);
  if (mine !== asked) return;
  failed.value = got === undefined;
  const before = answer.value;
  if (got !== undefined && (before?.before !== got.before || before?.after !== got.after))
    version.value += 1;
  gitAnswer.value = null;
  answer.value = got ?? null;
}

watch(
  [
    target,
    () => book.mirror.external,
    () => book.mirror.saveState,
    () => (isHistory.value ? book.mirror.history : 0),
  ],
  () => void load(),
  { immediate: true },
);

const againstWords = { previous: "vs. Version Before", now: "vs. Now" } as const;
function selectAgainst(event: Event): void {
  const now = target.value;
  if (now === null || !(event.target instanceof HTMLSelectElement)) return;
  ui.diff = { ...now, against: event.target.value === "now" ? "now" : "previous" };
}
const restores = computed(
  () => isHistory.value && dispatcher.available("ui.history.restore", { version: 1 }),
);
const cellActions = computed<readonly ChunkAction[]>(() =>
  restores.value ? [{ id: "restoreCell", label: "Restore Cell", icon: "discard" }] : [],
);
/** Puts one row's cell back as the version had it; a cell the version deleted, as the one before had it. */
function restoreCell(_action: string, cell: string): void {
  const found = versionAnswer.value;
  if (found === null) return;
  const row: DiffRow | undefined = found.notebook.rows.find(
    (each) => (each.after ?? each.before)?.id === cell,
  );
  const deleted = against.value === "previous" && row?.after === undefined;
  const cells =
    against.value === "now"
      ? [...new Set([row?.before?.id, row?.after?.id].filter((id) => id !== undefined))]
      : [cell];
  const version = deleted ? found.version.previous : found.version.id;
  if (version !== null) emit("command", "ui.history.restore", { version, cells });
}

function selectRef(event: Event): void {
  const now = target.value;
  if (now === null || !(event.target instanceof HTMLSelectElement)) return;
  const nextRef = event.target.value;
  if (nextRef === "" || nextRef === activeRef.value) return;
  ui.diff = { path: now.path, kind: "git", ref: nextRef };
}

const body = ref<HTMLElement | null>(null);
const text = ref<InstanceType<typeof TextDiff> | null>(null);
let at = -1;
function step(by: 1 | -1): void {
  if (text.value !== null) {
    text.value.next(by);
    return;
  }
  const changes = [...(body.value?.querySelectorAll<HTMLElement>("[data-change]") ?? [])];
  if (changes.length === 0) return;
  at = (at + by + changes.length) % changes.length;
  const change = changes[at];
  if (change !== undefined) {
    fastScrollIntoView(change, { scroller: body.value, block: "start" });
    change.focus({ preventScroll: true });
  }
}
watch(
  () => ui.diffStep,
  (askedStep) => {
    if (askedStep !== null) step(askedStep.by);
  },
);
const title = computed(() => {
  if (target.value === null) return "";
  if (isHistory.value) {
    const version = versionAnswer.value?.version;
    if (version === undefined) return `${target.value.path} (History)`;
    const when = `${dayOf(version.at)} ${clockOf(version.at)}`;
    return against.value === "now"
      ? `${target.value.path} (${when} \u2194 Now)`
      : `${target.value.path} (${when})`;
  }
  return isGit.value
    ? `${target.value.path} (${activeRef.value} \u2194 Working)`
    : `${target.value.path} (On Disk \u2194 Yours)`;
});
const notebook = computed(() => target.value !== null && isNotebookFile(target.value.path));
const toggleLayout = () =>
  void settings.set("diffEditor.renderSideBySide", !sideBySide.value, "user");
const icon = "ui:block-3.5 ui:inline-3.5";
</script>

<template>
  <section
    :aria-label="title"
    class="ui:flex ui:flex-col ui:bg-bg ui:block-full ui:min-block-0"
    data-testid="diff-page"
  >
    <PageTab
      :icon="isHistory ? History : GitCompare"
      :hint="target?.path"
      close-label="Close"
      close-testid="diff-close"
      @close="emit('command', 'ui.page.close')"
    >
      <span data-testid="diff-title">{{ title }}</span>
      <template #after>
        <div v-if="isGit" class="ui:flex ui:items-center ui:gap-1.5 ui:ps-2.5">
          <GitBranch class="ui:shrink-0 ui:text-muted ui:block-3 ui:inline-3" aria-hidden="true" />
          <select
            data-testid="diff-git-ref"
            aria-label="Compare with Git ref"
            :value="activeRef"
            class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-bg ui:px-2 ui:font-mono ui:text-tiny ui:text-fg ui:block-6 ui:max-inline-[12rem]"
            @change="selectRef"
          >
            <option v-for="refName in refChoices" :key="refName" :value="refName">
              {{ refName }}
            </option>
          </select>
        </div>
        <div v-if="isHistory" class="ui:flex ui:items-center ui:gap-1.5 ui:ps-2.5">
          <select
            data-testid="diff-against"
            aria-label="Compare with"
            :value="against"
            class="ui:cursor-pointer ui:rounded-control ui:border ui:border-border ui:bg-bg ui:px-2 ui:text-tiny ui:text-fg ui:block-6"
            @change="selectAgainst"
          >
            <option v-for="(words, key) in againstWords" :key="key" :value="key">
              {{ words }}
            </option>
          </select>
        </div>
        <span class="ui:flex-1" />
        <div class="ui:flex ui:items-center ui:gap-0.5 ui:pe-2">
          <IconButton
            v-if="restores && target?.cell === undefined && versionAnswer?.version.latest === false"
            label="Restore Notebook"
            data-testid="diff-restore"
            class="ui:block-6 ui:inline-6"
            @click="emit('command', 'ui.history.restore', { version: versionAnswer.version.id })"
          >
            <Undo2 :class="icon" aria-hidden="true" />
          </IconButton>
          <IconButton label="Previous Change" class="ui:block-6 ui:inline-6" @click="step(-1)">
            <ArrowUp :class="icon" aria-hidden="true" />
          </IconButton>
          <IconButton label="Next Change" class="ui:block-6 ui:inline-6" @click="step(1)">
            <ArrowDown :class="icon" aria-hidden="true" />
          </IconButton>
          <IconButton
            :label="sideBySide ? 'Inline View' : 'Side by Side View'"
            data-testid="diff-layout"
            class="ui:block-6 ui:inline-6"
            @click="toggleLayout"
          >
            <component :is="sideBySide ? Rows2 : Columns2" :class="icon" aria-hidden="true" />
          </IconButton>
          <DiffGear v-if="notebook" />
        </div>
      </template>
    </PageTab>
    <div ref="body" class="ui:flex-1 ui:overflow-y-auto ui:min-block-0">
      <p v-if="failed" class="ui:m-0 ui:p-6 ui:text-small ui:text-muted">
        {{ isHistory ? "History no longer has this version." : "The diff could not be read." }}
      </p>
      <template v-else-if="isHistory && versionAnswer !== null && target !== null">
        <p
          data-testid="diff-version"
          class="ui:m-0 ui:flex ui:items-baseline ui:gap-1.5 ui:px-6 ui:pbs-4 ui:text-ui ui:text-fg"
        >
          <span class="ui:shrink-0 ui:text-muted">{{ authorWords(versionAnswer.version) }}</span>
          <span class="ui:wrap-anywhere ui:min-inline-0">{{
            versionAnswer.version.prompt ?? versionWords(versionAnswer.version)
          }}</span>
        </p>
        <NotebookDiffView
          :key="`${target.path}:${String(target.version)}:${against}:${target.cell ?? ''}`"
          :diff="versionAnswer.notebook"
          :side-by-side="sideBySide"
          :actions="cellActions"
          @command="(id, args) => emit('command', id, args)"
          @action="restoreCell"
        />
      </template>
      <template v-else-if="isGit && gitAnswer !== null && target !== null">
        <p
          v-if="gitAnswer.before === gitAnswer.after"
          data-testid="diff-empty"
          class="ui:m-0 ui:p-6 ui:text-small ui:text-muted"
        >
          No changes compared to {{ gitAnswer.ref }}.
        </p>
        <template v-else>
          <div v-if="!gitAnswer.existsInRef" class="ui:px-4 ui:pbs-3">
            <span
              data-testid="diff-new-file"
              class="ui:inline-flex ui:items-center ui:rounded-pill ui:bg-well ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fg-2"
            >
              New in working tree (not in {{ gitAnswer.ref }})
            </span>
          </div>
          <TextDiff
            ref="text"
            :key="`${target.path}:git:${gitAnswer.ref}:${String(sideBySide)}:${String(version)}`"
            :before="gitAnswer.before"
            :after="gitAnswer.after"
            :language="notebook ? 'code' : languageOfPath(target.path)"
            :side-by-side="sideBySide"
            :label="target.path"
            :actions="[]"
          />
        </template>
      </template>
      <template v-else-if="answer !== null && target !== null">
        <p v-if="answer.kind === 'binary'" class="ui:m-0 ui:p-6 ui:text-small ui:text-muted">
          Binary file, not shown.
        </p>
        <p v-else-if="answer.kind === 'tooLarge'" class="ui:m-0 ui:p-6 ui:text-small ui:text-muted">
          Over 1 MiB, not shown.
        </p>
        <NotebookDiffView
          v-else-if="answer.kind === 'notebook' && answer.notebook !== undefined"
          :key="target.path"
          :diff="answer.notebook"
          :side-by-side="sideBySide"
          :actions="[]"
          @command="(id, args) => emit('command', id, args)"
        />
        <template v-else>
          <p
            v-if="answer.reason === 'notebookUnreadable'"
            class="ui:m-0 ui:px-6 ui:pbs-3 ui:text-tiny ui:text-muted"
          >
            Not a readable notebook; shown as text.
          </p>
          <TextDiff
            ref="text"
            :key="`${target.path}:${String(sideBySide)}:${String(version)}`"
            :before="answer.before ?? ''"
            :after="answer.after ?? ''"
            :language="notebook ? 'code' : languageOfPath(target.path)"
            :side-by-side="sideBySide"
            :label="target.path"
            :actions="[]"
          />
        </template>
      </template>
    </div>
  </section>
</template>
