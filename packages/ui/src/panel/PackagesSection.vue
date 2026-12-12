<!-- PackagesSection: npm package search (300ms debounced, immediate on Enter, monotonic sequence guard) and the workspace's installed packages. Multiple names, a version, a path or a URL install directly; a failed search or a registry without search explains why and falls back to Enter installing the exact name. Progress lines show during add/remove, missing packages from failed runs offer Install, and each installed row offers Copy Import and Remove. -->
<script setup lang="ts">
import { isPackageQuery } from "@jsnb/core";
import { Copy, Info, LoaderCircle, Search, X } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";

import { runsOff } from "../app/useShell";
import { useDispatcher } from "../commands/dispatch";
import Button from "../primitives/button/Button.vue";
import IconButton from "../primitives/icon-button/IconButton.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import TextInput from "../primitives/text-input/TextInput.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import Tooltip from "../primitives/tooltip/Tooltip.vue";
import TooltipContent from "../primitives/tooltip/TooltipContent.vue";
import TooltipTrigger from "../primitives/tooltip/TooltipTrigger.vue";
import { copyText } from "../store/clipboard";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import type { SearchAnswer } from "../store/workspace";
import { shownName as shown, useWorkspaceStore } from "../store/workspace";
import { note, rowAction, rowEnd, wordButton } from "./rows";
import { importLine, usage } from "./usage";
import { whenStarted } from "./whenStarted";

const SEARCH_DEBOUNCE_MS = 300;

const dispatcher = useDispatcher();
const workspace = useWorkspaceStore();
const notebook = useNotebookStore();
const ui = useUiStore();
const typed = ref("");
const names = computed(() => typed.value.split(/\s+/u).filter((name) => name !== ""));
const installed = computed(() => new Set(workspace.packages.map((each) => each.name)));
/** Missing names not installed since (the cell has not run again yet). */
const missing = computed(() =>
  notebook.missingPackages.filter((name) => !installed.value.has(name)),
);
const busy = computed(() => workspace.installing !== null);
const settings = useSettingsStore();
const manager = computed(() => {
  const value = settings.valueOf("packages.manager");
  return typeof value === "string" ? value : "";
});
/** The package manager the setting names; nothing for auto (the lockfile's). */
const managerNote = computed(() =>
  manager.value === "" || manager.value === "auto" ? undefined : manager.value,
);

/** Nothing writes in a view-only or closed tab. */
const off = computed(() => runsOff(notebook));

/** The search of what is typed: its results, or why it failed; null when nothing is searched. */
const found = shallowRef<SearchAnswer | string | null>(null);
const searching = ref(false);
let pending: AbortController | undefined;
let pause: ReturnType<typeof setTimeout> | undefined;
let requestSeq = 0;
let lastSearchedQuery: string | null = null;

/** One package name of two characters or more is a query; several names, a version, a path or a URL are an install,
 * never sent to the registry. */
const query = computed(() => {
  const text = typed.value.trim();
  return text.length >= 2 && !/\s/u.test(text) && isPackageQuery(text) ? text : null;
});

/** Cancels any pending debounce timer and aborts any in-flight search request. */
function cancelPending(): void {
  if (pause !== undefined) {
    clearTimeout(pause);
    pause = undefined;
  }
  pending?.abort();
  pending = undefined;
}

/** Runs a search immediately, invalidating any earlier pending or in-flight request via monotonic requestSeq. */
async function runSearch(text: string): Promise<void> {
  cancelPending();
  const seq = ++requestSeq;
  const mine = new AbortController();
  pending = mine;
  searching.value = true;
  try {
    const answer = await workspace.search(text, 10, mine.signal);
    if (seq !== requestSeq || mine.signal.aborted || answer === undefined) return;
    found.value = answer;
    lastSearchedQuery = text;
    searching.value = false;
  } catch (error) {
    if (seq !== requestSeq || mine.signal.aborted) return;
    found.value = error instanceof Error ? error.message : String(error);
    lastSearchedQuery = text;
    searching.value = false;
  } finally {
    if (pending === mine) pending = undefined;
  }
}

/** Stops any search and clears the field and results. */
function clearSearch(): void {
  cancelPending();
  requestSeq += 1;
  lastSearchedQuery = null;
  typed.value = "";
  found.value = null;
  searching.value = false;
}

// Debounces live registry searches on query changes; clearing or invalidating cancels pending/in-flight work.
watch(query, (text) => {
  cancelPending();
  requestSeq += 1;
  lastSearchedQuery = null;
  found.value = null;
  if (text === null) {
    searching.value = false;
    return;
  }
  searching.value = true;
  pause = setTimeout(() => {
    pause = undefined;
    void runSearch(text);
  }, SEARCH_DEBOUNCE_MS);
});

onBeforeUnmount(() => {
  cancelPending();
  requestSeq += 1;
});

const results = computed(() =>
  typeof found.value === "object" && found.value !== null ? found.value.results : [],
);

/** The registry's host when it offers no search, else undefined. */
const searchless = computed(() => {
  if (typeof found.value !== "object" || found.value?.exactOnly !== true) return undefined;
  try {
    return new URL(found.value.registry).host;
  } catch {
    return found.value.registry;
  }
});

/** True when Enter should install the typed exact spec(s) instead of searching. */
const canInstallFallback = computed(
  () =>
    names.value.length > 0 &&
    (query.value === null ||
      (!searching.value &&
        lastSearchedQuery === query.value &&
        (typeof found.value === "string" || searchless.value !== undefined))),
);

const weekly = (count: number | undefined) =>
  count === undefined
    ? ""
    : count >= 1_000_000
      ? `${(count / 1_000_000).toFixed(1)}M/wk`
      : count >= 1000
        ? `${(count / 1000).toFixed(1)}k/wk`
        : `${String(count)}/wk`;

const usageAt = (line: string) => (line.includes("  //") ? line.indexOf("  //") : line.length);
const codeOf = (line: string) => line.slice(0, usageAt(line));
const commentOf = (line: string) => line.slice(usageAt(line));

/** Installs `list`; what was typed stays until the add went through, so a refused name can be corrected. */
async function install(list: readonly string[]): Promise<void> {
  if (list.length === 0 || busy.value || off.value) return;
  const added = await dispatcher.request("ui.packages.install", { names: list });
  if (added !== undefined && list === names.value) clearSearch();
}

/** A search result added: the field and its results clear once it is installed. */
async function addResult(name: string): Promise<void> {
  if (busy.value || off.value) return;
  const added = await dispatcher.request("ui.packages.install", { names: [name] });
  if (added !== undefined) clearSearch();
}

/** Enter runs a searchable query immediately (canceling pending debounce), or installs an exact/non-searchable spec. */
function onEnter(): void {
  if (canInstallFallback.value) {
    void install(names.value);
    return;
  }
  const text = query.value;
  if (text !== null) void runSearch(text);
}

// an agent's install since the last look is in the list
whenStarted(notebook, workspace.refreshPackages);
</script>

<template>
  <section
    aria-label="Packages"
    data-section="packages"
    class="ui:flex ui:flex-col ui:gap-2 ui:pbe-2 ui:min-inline-0"
  >
    <form
      aria-label="Search or add packages"
      class="ui:flex ui:flex-col ui:gap-1.25 ui:min-inline-0"
      @submit.prevent="onEnter"
      @keydown.esc.stop="clearSearch"
    >
      <div class="ui:relative ui:flex ui:items-center ui:min-inline-0">
        <Search
          class="ui:pointer-events-none ui:absolute ui:inset-s-2 ui:text-muted ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        <TextInput
          id="package-names"
          v-model="typed"
          size="sm"
          placeholder="Search npm, or stripe zod@4"
          aria-label="Search npm or install packages"
          :aria-controls="results.length > 0 ? 'package-results' : undefined"
          class="ui:flex-1 ui:ps-6 ui:pe-6 ui:font-mono ui:font-normal"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter.prevent="onEnter"
        />
        <LoaderCircle
          v-if="searching"
          data-part="search-spinner"
          class="ui:pointer-events-none ui:absolute ui:inset-e-2 ui:animate-spin ui:text-muted ui:block-3 ui:inline-3 ui:motion-reduce:animate-none"
          aria-hidden="true"
        />
        <button
          v-else-if="typed !== ''"
          type="button"
          aria-label="Clear search"
          data-part="search-clear"
          class="ui:absolute ui:inset-e-1 ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:p-0 ui:text-muted ui:block-4.5 ui:inline-4.5 ui:hover:text-fg"
          @click="clearSearch"
        >
          <X class="ui:block-3 ui:inline-3" aria-hidden="true" />
        </button>
      </div>

      <p
        v-if="searching"
        data-part="packages-searching"
        role="status"
        aria-live="polite"
        class="ui:m-0 ui:flex ui:items-center ui:px-1 ui:py-1 ui:text-tiny ui:text-muted"
      >
        <span>Searching</span>
        <span class="search-dots" aria-hidden="true"
          ><span class="search-dot search-dot-1">.</span
          ><span class="search-dot search-dot-2">.</span
          ><span class="search-dot search-dot-3">.</span></span
        >
      </p>

      <template v-else>
        <p
          v-if="typeof found === 'string'"
          class="ui:m-0 ui:px-1 ui:text-tiny ui:wrap-anywhere ui:text-muted"
          data-testid="search-failure"
        >
          {{ found }}
        </p>
        <p
          v-else-if="searchless !== undefined"
          class="ui:m-0 ui:px-1 ui:text-tiny ui:wrap-anywhere ui:text-muted"
          data-testid="search-unsupported"
        >
          No search on {{ searchless }}
        </p>
        <p
          v-else-if="found !== null && results.length === 0"
          class="ui:m-0 ui:px-1 ui:text-tiny ui:text-muted"
        >
          No packages found
        </p>
        <p
          v-if="typeof found === 'string' || searchless !== undefined"
          class="ui:m-0 ui:px-1 ui:text-tiny ui:text-muted"
          data-testid="search-fallback"
        >
          <Kbd class="ui:ms-0 ui:text-fg-2">Enter</Kbd> installs an exact name or name@version
        </p>
        <div v-if="canInstallFallback" class="ui:flex ui:items-center ui:gap-1.5 ui:px-0.5">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            :disabled="names.length === 0 || busy || off"
          >
            Install<Kbd class="ui:text-current ui:opacity-75">Enter</Kbd>
          </Button>
        </div>
        <ul
          v-if="results.length > 0"
          id="package-results"
          aria-label="Search results"
          class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:rounded-control ui:bg-head ui:p-1"
          data-testid="search-results"
        >
          <li
            v-for="each in results"
            :key="each.name"
            class="ui:flex ui:flex-col ui:gap-0.25 ui:rounded-control ui:px-1.5 ui:py-1 ui:min-inline-0 ui:hover:bg-sheet ui:has-[:focus-visible]:bg-sheet"
            :data-result="each.name"
          >
            <p class="ui:m-0 ui:flex ui:items-center ui:gap-1.5 ui:min-inline-0">
              <span
                class="ui:flex-1 ui:ellipsis ui:font-mono ui:text-[0.71875rem] ui:font-semibold ui:text-fg ui:min-inline-0"
                :title="each.name"
                >{{ each.name }}</span
              >
              <button
                type="button"
                :aria-label="`Add ${each.name}`"
                :class="[wordButton, 'ui:bg-sheet']"
                :disabled="busy || off"
                @click="addResult(each.name)"
              >
                Add
              </button>
            </p>
            <p class="ui:m-0 ui:flex ui:items-center ui:gap-1.5 ui:text-tiny ui:text-muted">
              <span v-if="each.version !== undefined">{{ each.version }}</span>
              <span v-if="each.weeklyDownloads !== undefined">{{
                weekly(each.weeklyDownloads)
              }}</span>
            </p>
            <p
              v-if="each.description !== ''"
              class="ui:m-0 ui:ellipsis ui:text-tiny ui:text-fg-2"
              :title="each.description"
            >
              {{ each.description }}
            </p>
          </li>
        </ul>
      </template>
    </form>

    <div
      v-if="workspace.installing !== null"
      role="group"
      aria-label="Install progress"
      class="ui:flex ui:flex-col ui:gap-0.5 ui:rounded-control ui:bg-head ui:px-1.75 ui:py-1.5 ui:font-mono ui:text-tiny ui:text-fg-2"
      data-testid="install-progress"
    >
      <p class="ui:m-0 ui:text-fg">
        {{ workspace.installing.action === "remove" ? "Removing" : "Installing" }}
        {{ workspace.installing.names.map(shown).join(", ") }}…
      </p>
      <p
        v-for="(line, at) in workspace.installing.lines.slice(-6)"
        :key="at"
        class="ui:m-0 ui:ellipsis"
      >
        {{ line }}
      </p>
    </div>

    <div
      v-if="workspace.failure !== null && workspace.installing === null"
      role="alert"
      class="ui:flex ui:flex-col ui:gap-0.5 ui:rounded-control ui:bg-err-soft ui:px-1.75 ui:py-1.5 ui:text-tiny"
      data-testid="install-failure"
    >
      <p class="ui:m-0 ui:flex ui:items-center ui:gap-2 ui:font-semibold ui:text-err-text">
        <span class="ui:flex-1">
          {{ workspace.failure.action === "add" ? "Could not install" : "Could not remove" }}
          {{ workspace.failure.names.map(shown).join(", ") }}
        </span>
        <button
          type="button"
          :class="[wordButton, 'ui:bg-sheet']"
          @click="workspace.failure = null"
        >
          Dismiss
        </button>
      </p>
      <p class="ui:m-0 ui:font-mono ui:wrap-anywhere ui:text-fg">{{ workspace.failure.error }}</p>
    </div>

    <div v-if="missing.length > 0" class="ui:flex ui:flex-col ui:gap-0.5">
      <p id="missing-title" class="ui:m-0 ui:px-1 ui:text-tiny ui:font-medium ui:text-muted">
        Missing
      </p>
      <ul aria-labelledby="missing-title" class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0">
        <li
          v-for="name in missing"
          :key="name"
          class="ui:flex ui:items-center ui:gap-2 ui:ps-1.75 ui:pe-1 ui:block-6.5"
        >
          <span class="ui:flex-1 ui:ellipsis ui:font-mono ui:text-[0.71875rem] ui:text-fg">{{
            name
          }}</span>
          <button
            type="button"
            :class="[wordButton, 'ui:bg-sheet']"
            :disabled="busy || off"
            @click="install([name])"
          >
            Install {{ name }}
          </button>
        </li>
      </ul>
    </div>

    <div class="ui:flex ui:flex-col ui:gap-0.5 ui:min-inline-0">
      <div class="ui:flex ui:items-center ui:gap-1.5 ui:px-1 ui:block-6 ui:min-inline-0">
        <span class="ui:text-tiny ui:font-medium ui:text-muted">Installed</span>
        <span
          data-part="count"
          class="ui:shrink-0 ui:rounded-[1em] ui:bg-well ui:px-1.5 ui:text-center ui:font-mono ui:text-[0.6875rem] ui:font-medium ui:text-fg-2 ui:min-inline-[1.25rem]"
          >{{ workspace.packages.length }}</span
        >
        <span v-if="managerNote" class="ui:ellipsis ui:text-tiny ui:text-muted">{{
          managerNote
        }}</span>
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              data-part="info"
              aria-label="Packages Usage"
              class="ui:inline-flex ui:shrink-0 ui:cursor-help ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:p-0 ui:text-muted ui:block-5 ui:inline-5 ui:hover:text-fg"
            >
              <Info class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="start"
            data-testid="usage"
            class="ui:flex ui:flex-col ui:gap-0.5 ui:max-inline-[min(36rem,90vw)]"
          >
            <code
              v-for="line in usage.packages"
              :key="line"
              class="ui:leading-snug ui:font-mono ui:whitespace-pre"
              >{{ codeOf(line) }}<span class="ui:text-pop-muted">{{ commentOf(line) }}</span></code
            >
          </TooltipContent>
        </Tooltip>
      </div>

      <ul
        v-if="workspace.packages.length > 0"
        aria-label="Installed packages"
        class="ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0"
      >
        <li
          v-for="each in workspace.packages"
          :key="each.name"
          class="ui:group/row ui:flex ui:items-center ui:gap-2 ui:rounded-control ui:ps-1.75 ui:pe-1 ui:block-6.5 ui:min-inline-0 ui:hover:bg-sheet ui:has-[:focus-visible]:bg-sheet"
        >
          <span class="ui:ellipsis ui:font-mono ui:text-[0.71875rem] ui:text-fg ui:min-inline-0">{{
            each.name
          }}</span>
          <Tip
            v-if="/^(?:file|link):/u.test(each.version)"
            label="Local Package"
            :detail="each.version"
          >
            <span :class="rowEnd">local</span>
          </Tip>
          <span v-else :class="rowEnd">{{ each.version }}</span>
          <IconButton
            label="Copy Import"
            :detail="importLine(each.name)"
            :class="[rowAction, 'ui:block-5 ui:inline-5']"
            data-part="copy-code"
            @click="copyText(ui, importLine(each.name), 'the import')"
            ><Copy class="ui:block-3 ui:inline-3" aria-hidden="true"
          /></IconButton>
          <button
            type="button"
            :aria-label="`Remove ${each.name}`"
            :class="[wordButton, rowAction]"
            :disabled="busy || off"
            @click="dispatcher.dispatch('ui.packages.remove', { names: [each.name] })"
          >
            Remove
          </button>
        </li>
      </ul>
      <p v-else :class="note">No packages installed</p>
    </div>
  </section>
</template>

<style scoped>
.search-dots {
  display: inline-flex;
}

.search-dot {
  opacity: 0;
}

.search-dot-1 {
  animation: jsnb-ui-search-dot-1 1.2s steps(1, end) infinite;
}

.search-dot-2 {
  animation: jsnb-ui-search-dot-2 1.2s steps(1, end) infinite;
}

.search-dot-3 {
  animation: jsnb-ui-search-dot-3 1.2s steps(1, end) infinite;
}

@keyframes jsnb-ui-search-dot-1 {
  0%,
  24.9% {
    opacity: 0;
  }

  25%,
  100% {
    opacity: 1;
  }
}

@keyframes jsnb-ui-search-dot-2 {
  0%,
  49.9% {
    opacity: 0;
  }

  50%,
  100% {
    opacity: 1;
  }
}

@keyframes jsnb-ui-search-dot-3 {
  0%,
  74.9% {
    opacity: 0;
  }

  75%,
  100% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .search-dot {
    animation: none;
    opacity: 1;
  }
}
</style>
