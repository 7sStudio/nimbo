<!-- HelpSearch: macOS/Cursor/JetBrains-style live search bar embedded at the top of the Help menu, searching Settings, Commands, and Keyboard Shortcuts. -->
<script setup lang="ts">
import { Keyboard, Search, Settings, Terminal } from "@lucide/vue";
import { computed, nextTick, onMounted, ref, watch } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { keyWords } from "../keyboard/keymap";
import { paletteCatalogue, shownEntries } from "../overlays/palette";
import { groupsOf, itemTitle, matching } from "../panel/settingsFields";
import Kbd from "../primitives/kbd/Kbd.vue";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";

const props = defineProps<{ mac: boolean }>();
const emit = defineEmits<{
  choose: [command: string, args?: Record<string, unknown>];
  close: [];
  searching: [active: boolean];
}>();

const dispatcher = useDispatcher();
const settings = useSettingsStore();
const ui = useUiStore();

const query = ref("");
const activeIndex = ref(0);
const input = ref<HTMLInputElement | null>(null);

type Hit =
  | {
      readonly kind: "setting";
      readonly key: string;
      readonly label: string;
      readonly detail: string;
    }
  | {
      readonly kind: "command";
      readonly key: string;
      readonly label: string;
      readonly command: string;
      readonly args?: Record<string, unknown>;
      readonly keys: readonly string[];
    }
  | {
      readonly kind: "shortcuts";
      readonly key: string;
      readonly label: string;
      readonly query: string;
    };

const trimmed = computed(() => query.value.trim());

const settingHits = computed<readonly Hit[]>(() => {
  const q = trimmed.value;
  if (q === "") return [];
  const groups = matching(groupsOf(settings.schema), q);
  const out: Hit[] = [];
  for (const group of groups) {
    for (const field of group.fields) {
      out.push({
        kind: "setting",
        key: `setting:${field.key}`,
        label: `${group.name}: ${itemTitle(group.name, field.title)}`,
        detail: field.key,
      });
      if (out.length >= 6) return out;
    }
  }
  return out;
});

const commandHits = computed<readonly Hit[]>(() => {
  const q = trimmed.value.toLowerCase();
  if (q === "") return [];
  const words = q.split(/\s+/u).filter((w) => w !== "");
  const catalogue = paletteCatalogue(dispatcher.commands);
  const entries = shownEntries(catalogue, dispatcher.find, ui.recent);
  const out: Hit[] = [];
  for (const entry of entries) {
    if (!dispatcher.available(entry.command, entry.args)) continue;
    const hay = `${entry.title} ${entry.command}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    out.push({
      kind: "command",
      key: `cmd:${entry.key}`,
      label: entry.title,
      command: entry.command,
      ...(entry.args === undefined ? {} : { args: entry.args }),
      keys: entry.keys,
    });
    if (out.length >= 6) break;
  }
  return out;
});

const allHits = computed<readonly Hit[]>(() => {
  const q = trimmed.value;
  if (q === "") return [];
  const list: Hit[] = [...settingHits.value, ...commandHits.value];
  list.push({
    kind: "shortcuts",
    key: "shortcuts:search",
    label: `Search “${q}” in Keyboard Shortcuts`,
    query: q,
  });
  return list;
});

watch(trimmed, (now) => {
  activeIndex.value = 0;
  emit("searching", now !== "");
});

onMounted(() => {
  void nextTick(() => {
    input.value?.focus();
  });
});

function pick(hit: Hit): void {
  if (hit.kind === "setting") {
    emit("choose", "ui.settings.open", { query: hit.detail });
  } else if (hit.kind === "command") {
    emit("choose", hit.command, hit.args);
  } else {
    emit("choose", "ui.shortcuts.open", { query: hit.query });
  }
  emit("close");
}

function pickShortcuts(): void {
  emit("choose", "ui.shortcuts.open", { query: trimmed.value });
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (query.value !== "") {
      event.preventDefault();
      event.stopPropagation();
      query.value = "";
    }
    return;
  }
  const hits = allHits.value;
  if (event.key === "ArrowDown" && hits.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    activeIndex.value = (activeIndex.value + 1) % hits.length;
    return;
  }
  if (event.key === "ArrowUp" && hits.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    activeIndex.value = (activeIndex.value - 1 + hits.length) % hits.length;
    return;
  }
  if (event.key === "Enter" && hits.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    const chosen = hits[activeIndex.value] ?? hits[0];
    if (chosen !== undefined) pick(chosen);
    return;
  }
  // Keep typing inside the search input instead of Reka menu typeahead stealing letters.
  event.stopPropagation();
}
</script>

<template>
  <div
    data-part="help-search"
    class="ui:flex ui:flex-col ui:gap-1 ui:p-1 ui:inline-[19rem]"
    @click.stop
  >
    <label class="ui:relative ui:flex ui:items-center">
      <Search
        class="ui:pointer-events-none ui:absolute ui:inset-s-2 ui:text-muted ui:block-3.5 ui:inline-3.5"
        aria-hidden="true"
      />
      <input
        ref="input"
        v-model="query"
        type="search"
        data-testid="help-search"
        aria-label="Search settings, commands, and shortcuts"
        placeholder="Search settings, commands…"
        class="ui:rounded-small ui:border ui:border-border ui:bg-ground ui:ps-7 ui:pe-2 ui:font-inherit ui:text-small ui:text-fg ui:outline-none ui:block-7 ui:inline-full ui:focus:border-accent"
        @keydown="onKeydown"
      />
    </label>

    <div
      v-if="trimmed !== ''"
      data-testid="help-search-results"
      class="ui:flex ui:flex-col ui:gap-0.5 ui:overflow-y-auto ui:pt-1 ui:max-block-[20rem]"
    >
      <template v-if="settingHits.length > 0">
        <div class="ui:px-2 ui:py-0.5 ui:text-tiny ui:font-semibold ui:text-muted">Settings</div>
        <button
          v-for="(hit, idx) in settingHits"
          :key="hit.key"
          type="button"
          data-part="help-hit"
          :data-active="activeIndex === idx ? '' : undefined"
          class="ui:flex ui:cursor-pointer ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:bg-transparent ui:px-2 ui:py-1 ui:text-start ui:font-inherit ui:text-small ui:text-fg ui:hover:bg-surface-2 ui:data-[active]:bg-surface-2"
          @mouseenter="activeIndex = idx"
          @click="pick(hit)"
        >
          <Settings
            class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
            aria-hidden="true"
          />
          <span class="ui:flex ui:flex-1 ui:flex-col ui:min-inline-0">
            <span class="ui:ellipsis">{{ hit.label }}</span>
            <span
              v-if="hit.kind === 'setting'"
              class="ui:ellipsis ui:font-mono ui:text-tiny ui:text-muted"
              >{{ hit.detail }}</span
            >
          </span>
        </button>
      </template>

      <template v-if="commandHits.length > 0">
        <div class="ui:px-2 ui:py-0.5 ui:text-tiny ui:font-semibold ui:text-muted">Commands</div>
        <button
          v-for="(hit, idx) in commandHits"
          :key="hit.key"
          type="button"
          data-part="help-hit"
          :data-active="activeIndex === settingHits.length + idx ? '' : undefined"
          class="ui:flex ui:cursor-pointer ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:bg-transparent ui:px-2 ui:py-1 ui:text-start ui:font-inherit ui:text-small ui:text-fg ui:hover:bg-surface-2 ui:data-[active]:bg-surface-2"
          @mouseenter="activeIndex = settingHits.length + idx"
          @click="pick(hit)"
        >
          <Terminal
            class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
            aria-hidden="true"
          />
          <span class="ui:flex-1 ui:ellipsis ui:min-inline-0">{{ hit.label }}</span>
          <span
            v-if="hit.kind === 'command' && hit.keys.length > 0"
            class="ui:flex ui:shrink-0 ui:gap-1"
          >
            <Kbd v-for="k in hit.keys" :key="k">{{ keyWords(k, props.mac) }}</Kbd>
          </span>
        </button>
      </template>

      <button
        v-if="allHits.length > 0"
        type="button"
        data-part="help-hit"
        :data-active="activeIndex === allHits.length - 1 ? '' : undefined"
        class="ui:mt-0.5 ui:flex ui:cursor-pointer ui:items-center ui:gap-2 ui:rounded-small ui:border-0 ui:border-t ui:border-border ui:bg-transparent ui:px-2 ui:py-1.5 ui:text-start ui:font-inherit ui:text-small ui:text-fg-2 ui:hover:bg-surface-2 ui:hover:text-fg ui:data-[active]:bg-surface-2"
        @mouseenter="activeIndex = allHits.length - 1"
        @click="pickShortcuts()"
      >
        <Keyboard class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        <span class="ui:ellipsis">Search “{{ trimmed }}” in Keyboard Shortcuts</span>
      </button>
    </div>
  </div>
</template>
