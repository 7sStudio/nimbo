<!-- HistoryView: the notebook's local history: its versions by day, each with who made it (you, an agent, another program), what it did and when; a click shows what it changed in the diff editor, its arrow brings the notebook back to it. A text narrows the list to the versions whose cells held it; Cell History to one cell's. Below, the cells deleted from the notebook, each brought back alone. -->
<script setup lang="ts">
import type { HistoryVersion } from "@jsnb/core";
import { Bot, ChevronDown, FileText, Search, Trash2, Undo2, User, X } from "@lucide/vue";
import { computed, onBeforeUnmount } from "vue";

import TypeIcon from "../cells/TypeIcon.vue";
import { useCellNames } from "../cells/names";
import { typeTone } from "../cells/tones";
import { useDispatcher } from "../commands/dispatch";
import { useNow } from "../composables/useNow";
import IconButton from "../primitives/icon-button/IconButton.vue";
import TextInput from "../primitives/text-input/TextInput.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import { useHistoryStore } from "../store/history";
import ProviderIcon from "./ProviderIcon.vue";
import Section from "./Section.vue";
import ViewHead from "./ViewHead.vue";
import {
  authorWords,
  byDay,
  cellWords,
  clockOf,
  dayOf,
  lineCounts,
  providerOf,
  versionWords,
} from "./historyWords";
import { note, rowAction, rowButton, rowEnd, wordButton } from "./rows";

const dispatcher = useDispatcher();
const history = useHistoryStore();
const names = useCellNames();
onBeforeUnmount(history.follow());

const now = useNow(() => true, 60_000);
const days = computed(() => byDay(history.versions, new Date(now.value)));
const times = computed(() => new Map(history.versions.map((version) => [version.id, version.at])));
const wordsOf = (version: HistoryVersion): string => versionWords(version, times.value);
const cellName = computed(() => {
  if (history.cell === null) return "";
  const known = history.versions.flatMap((version) =>
    version.changes.filter((each) => each.cell === history.cell && each.name !== ""),
  )[0]?.name;
  const now = names.value.get(history.cell) ?? "";
  return now === "" ? (known ?? history.cell) : now;
});
/** What Restore brings back from a row: the version, or in one cell's history that cell, as it was before when the
 * version deleted it; null when there is nothing to bring back. */
function restoreArgs(version: HistoryVersion): Record<string, unknown> | null {
  if (history.cell === null) return version.latest ? null : { version: version.id };
  const cells = [history.cell];
  const deleted = version.changes.some(
    (each) => each.cell === history.cell && each.change === "deleted",
  );
  if (!deleted) return version.latest ? null : { version: version.id, cells };
  return version.previous === null ? null : { version: version.previous, cells };
}
const restore = (version: HistoryVersion): void => {
  const args = restoreArgs(version);
  if (args !== null) void dispatcher.dispatch("ui.history.restore", args);
};
const writes = computed(() => dispatcher.available("ui.history.restore", { version: 1 }));
const searching = computed(() => history.query.trim() !== "");
const detail = (version: HistoryVersion): string => {
  const cells = cellWords(version.changes);
  return [`${authorWords(version)}, ${clockOf(version.at)}`, cells].filter(Boolean).join(" · ");
};
const open = (version: number): void => {
  void dispatcher.dispatch("ui.history.diff", {
    version,
    ...(history.cell === null ? {} : { cell: history.cell }),
  });
};
const icon = "ui:shrink-0 ui:block-3.25 ui:inline-3.25";
const small = "ui:block-5 ui:inline-5";
</script>

<template>
  <ViewHead id="side-title" title="History" region="side">
    <IconButton
      v-if="writes && history.versions.length > 0"
      label="Clear History…"
      class="ui:ms-auto ui:block-6 ui:inline-6"
      @click="dispatcher.dispatch('ui.history.clear')"
    >
      <Trash2 class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
    </IconButton>
  </ViewHead>
  <label class="ui:relative ui:flex ui:shrink-0 ui:items-center ui:pbe-2">
    <span class="ui:visually-hidden">Search the earlier versions</span>
    <Search
      class="ui:pointer-events-none ui:absolute ui:inset-s-2 ui:text-muted ui:block-3 ui:inline-3"
      aria-hidden="true"
    />
    <TextInput
      v-model="history.query"
      size="sm"
      placeholder="Search earlier code"
      data-testid="history-search"
      class="ui:flex-1 ui:ps-6"
    />
  </label>
  <div v-if="history.cell !== null" class="ui:flex ui:shrink-0 ui:pbe-2">
    <button
      type="button"
      data-testid="history-cell"
      :aria-label="`${cellName}, Show All Versions`"
      class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-[1em] ui:border ui:border-border ui:bg-sheet ui:px-2 ui:font-mono ui:text-tiny ui:text-fg-2 ui:block-6 ui:max-inline-full ui:hover:text-fg"
      @click="history.cell = null"
    >
      <span class="ui:ellipsis">{{ cellName }}</span>
      <X class="ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
    </button>
  </div>
  <div
    class="ui:flex ui:flex-1 ui:flex-col ui:overflow-y-auto ui:min-block-0"
    data-testid="history"
  >
    <p v-if="history.failure !== null" role="status" :class="note">{{ history.failure }}</p>
    <p v-else-if="history.loaded && history.versions.length === 0" :class="note">
      {{ searching ? "No results" : "No changes yet" }}
    </p>
    <section v-for="group in days" :key="group.day" :aria-label="group.day" class="ui:pbe-2">
      <h3
        class="ui:m-0 ui:flex ui:items-center ui:ps-1 ui:text-tiny ui:font-semibold ui:text-fg-2 ui:block-6"
      >
        {{ group.day }}
      </h3>
      <ul class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0">
        <li
          v-for="version in group.versions"
          :key="version.id"
          data-part="version"
          :data-by="version.by"
          class="ui:group/row ui:relative ui:flex ui:items-center"
        >
          <Tip :label="wordsOf(version)" :detail="detail(version)" side="right">
            <button
              type="button"
              :aria-current="history.shown === version.id ? 'true' : undefined"
              :class="rowButton"
              @click="open(version.id)"
            >
              <User
                v-if="version.by === 'user'"
                :class="[icon, 'ui:text-muted']"
                aria-hidden="true"
              />
              <FileText
                v-else-if="version.by === 'external'"
                :class="[icon, 'ui:text-muted']"
                aria-hidden="true"
              />
              <ProviderIcon
                v-else-if="providerOf(version.agent) !== null"
                :provider="providerOf(version.agent) ?? 'http'"
                :class="[icon, 'ui:text-agent']"
              />
              <Bot v-else :class="[icon, 'ui:text-agent']" aria-hidden="true" />
              <span class="ui:visually-hidden">{{ authorWords(version) }}: </span>
              <span class="ui:ellipsis ui:min-inline-0">{{ wordsOf(version) }}</span>
              <span
                :class="[
                  rowEnd,
                  'ui:flex ui:items-center ui:gap-1.5',
                  writes && restoreArgs(version) !== null
                    ? 'ui:group-hover/row:invisible ui:group-has-[:focus-visible]/row:invisible'
                    : '',
                ]"
              >
                <span
                  v-if="lineCounts(version.changes).added > 0"
                  class="ui:font-mono ui:text-ok-text"
                  >+{{ lineCounts(version.changes).added }}</span
                >
                <span
                  v-if="lineCounts(version.changes).removed > 0"
                  class="ui:font-mono ui:text-err-text"
                  >−{{ lineCounts(version.changes).removed }}</span
                >
                <time :datetime="version.at">{{ clockOf(version.at) }}</time>
              </span>
            </button>
          </Tip>
          <IconButton
            v-if="writes && restoreArgs(version) !== null"
            :label="history.cell === null ? 'Restore Notebook' : 'Restore Cell'"
            side="top"
            :class="[small, rowAction, 'ui:absolute ui:inset-e-1']"
            @click="restore(version)"
          >
            <Undo2 class="ui:block-3 ui:inline-3" aria-hidden="true" />
          </IconButton>
        </li>
      </ul>
    </section>
    <button
      v-if="history.more"
      type="button"
      data-testid="history-older"
      :class="[wordButton, 'ui:self-start ui:text-muted']"
      @click="history.older()"
    >
      <ChevronDown class="ui:block-3 ui:inline-3" aria-hidden="true" />
      Show Older
    </button>
    <Section
      v-if="history.cell === null && !searching && history.deletedCells.length > 0"
      name="deleted-cells"
      title="Deleted Cells"
      :count="history.deletedCells.length"
    >
      <ul aria-label="Deleted cells" class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0">
        <li
          v-for="cell in history.deletedCells"
          :key="cell.cell"
          class="ui:group/row ui:relative ui:flex ui:items-center"
        >
          <Tip
            :label="cell.source.split('\n').slice(0, 6).join('\n')"
            :detail="`Deleted by ${authorWords(cell) === 'You' ? 'you' : authorWords(cell)}, ${dayOf(cell.at)} ${clockOf(cell.at)}`"
            side="right"
          >
            <button
              type="button"
              :class="rowButton"
              @click="dispatcher.dispatch('ui.history.open', { cell: cell.cell })"
            >
              <TypeIcon :type="cell.type" :class="[icon, typeTone[cell.type]]" />
              <span
                :class="[
                  'ui:ellipsis ui:min-inline-0',
                  cell.type === 'markdown' ? '' : 'ui:font-mono',
                ]"
                >{{ cell.name || cell.source.trim().split("\n")[0] }}</span
              >
              <time
                :datetime="cell.at"
                :class="[rowEnd, writes ? 'ui:group-hover/row:invisible' : '']"
                >{{ dayOf(cell.at) === "Today" ? clockOf(cell.at) : dayOf(cell.at) }}</time
              >
            </button>
          </Tip>
          <IconButton
            v-if="writes"
            label="Restore Cell"
            side="top"
            :class="[small, rowAction, 'ui:absolute ui:inset-e-1']"
            @click="
              dispatcher.dispatch('ui.history.restore', {
                version: cell.version,
                cells: [cell.cell],
              })
            "
          >
            <Undo2 class="ui:block-3 ui:inline-3" aria-hidden="true" />
          </IconButton>
        </li>
      </ul>
    </Section>
  </div>
</template>
