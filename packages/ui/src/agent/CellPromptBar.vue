<!-- CellPromptBar: inline cell- or selection-scoped agent prompt bar (Mod+Shift+K or floating Edit pill); stands above the selected lines in room the editor makes for it. -->
<script setup lang="ts">
import type { AgentSelection, CellId } from "@jsnb/core";
import { ArrowUp, Sparkles, X } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { overlayHost } from "../primitives/overlay";
import Tip from "../primitives/tooltip/Tip.vue";
import { useAgentStore } from "../store/agent";
import type { EditorSelection } from "../store/fold";
import { useNotebookStore } from "../store/notebook";
import { editorPromptSpace, editorSelectionRect, focusEditor } from "../store/typed";
import { useUiStore } from "../store/ui";
import { cellHasError } from "./cellMeta";
import SelectionPill from "./SelectionPill.vue";

type QuickPreset = {
  readonly id: "fix" | "refactor" | "explain" | "types";
  readonly label: string;
  readonly prompt: string;
  readonly tone: "err" | "default";
};

type FloatingPlacement = {
  readonly top: number;
  readonly left: number;
  readonly width: number;
};

const FLOATING_GAP = 8;
const EDGE_MARGIN = 8;
const MAX_FLOATING_WIDTH = 544;
const MIN_FLOATING_WIDTH = 280;
const FALLBACK_BAR_HEIGHT = 76;

const props = defineProps<{
  cell: CellId;
  hasError?: boolean;
}>();

const agent = useAgentStore();
const notebook = useNotebookStore();
const ui = useUiStore();
const draft = ref("");
const input = ref<HTMLInputElement | null>(null);
const bar = ref<HTMLElement | null>(null);
const wasEditing = ui.mode === "edit" && ui.selected === props.cell;

const activeSelection = computed<EditorSelection | null>(() =>
  agent.inlineSelection?.cell === props.cell ? agent.inlineSelection : null,
);

const floatingPlacement = ref<FloatingPlacement | null>(null);
const floating = computed(() => floatingPlacement.value !== null);
const portalTarget = computed(() =>
  typeof document !== "undefined" && document.querySelector(overlayHost) !== null
    ? overlayHost
    : "body",
);

const floatingStyle = computed<Record<string, string> | undefined>(() => {
  const pos = floatingPlacement.value;
  if (pos === null) return undefined;
  return {
    top: `${String(Math.round(pos.top))}px`,
    left: `${String(Math.round(pos.left))}px`,
    width: `${String(Math.round(pos.width))}px`,
  };
});

function measureFloating(): void {
  const sel = activeSelection.value;
  if (sel === null) {
    floatingPlacement.value = null;
    return;
  }
  const rect = editorSelectionRect(props.cell, sel.from, sel.to);
  if (rect === null) {
    floatingPlacement.value = null;
    return;
  }
  const viewportWidth = window.innerWidth;
  const maxW = Math.min(
    MAX_FLOATING_WIDTH,
    Math.max(MIN_FLOATING_WIDTH, viewportWidth - EDGE_MARGIN * 2),
  );
  const editorWidth = Math.max(0, rect.editorRight - rect.editorLeft);
  const width =
    editorWidth > 0
      ? Math.min(maxW, Math.max(MIN_FLOATING_WIDTH, editorWidth - EDGE_MARGIN * 2))
      : maxW;
  const rawLeft = editorWidth > 0 ? rect.editorLeft + EDGE_MARGIN : rect.left;
  const left = Math.max(EDGE_MARGIN, Math.min(rawLeft, viewportWidth - width - EDGE_MARGIN));

  const barHeight =
    bar.value !== null && bar.value.offsetHeight > 0 ? bar.value.offsetHeight : FALLBACK_BAR_HEIGHT;
  // over its line while that is in view, else at the nearer edge of the notebook: never over the tabs or off the page
  const top = Math.max(
    rect.viewTop + EDGE_MARGIN,
    Math.min(rect.top - barHeight - FLOATING_GAP, rect.viewBottom - barHeight - EDGE_MARGIN),
  );
  floatingPlacement.value = { top, left, width };
}

/** The room the bar has in the editor: made for its height, measured again once it is there. */
let room: { readonly cell: CellId; readonly at: number; readonly height: number } | null = null;
function makeRoom(): void {
  const sel = activeSelection.value;
  const height = bar.value === null || !floating.value ? 0 : bar.value.offsetHeight;
  const next =
    sel === null || height === 0
      ? null
      : { cell: props.cell, at: sel.from, height: height + FLOATING_GAP * 2 };
  if (next?.at === room?.at && next?.height === room?.height) return;
  editorPromptSpace(props.cell, next);
  room = next;
  scheduleMeasure();
}

let rafId = 0;
function scheduleMeasure(): void {
  if (rafId !== 0) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = 0;
    measureFloating();
  });
}

let tracking = false;
function startTracking(): void {
  if (tracking) return;
  tracking = true;
  window.addEventListener("scroll", scheduleMeasure, { capture: true, passive: true });
  window.addEventListener("resize", scheduleMeasure, { passive: true });
}

function stopTracking(): void {
  if (!tracking) return;
  tracking = false;
  window.removeEventListener("scroll", scheduleMeasure, true);
  window.removeEventListener("resize", scheduleMeasure);
  if (rafId !== 0) {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

watch(
  activeSelection,
  (sel) => {
    measureFloating();
    if (sel !== null && floatingPlacement.value !== null) {
      startTracking();
      void nextTick(() => {
        makeRoom();
        input.value?.focus({ preventScroll: true });
      });
    } else {
      makeRoom();
      stopTracking();
    }
  },
  { immediate: true },
);

watch(
  () => draft.value.trim() === "",
  () => {
    if (floating.value) void nextTick(makeRoom);
  },
);

const hasCellError = computed(() => {
  if (props.hasError) return true;
  const cell = notebook.byId.get(props.cell);
  const diagCount = notebook.mirror.diagnostics.get(props.cell)?.length ?? 0;
  return cell !== undefined ? cellHasError(cell, diagCount) : diagCount > 0;
});

const presets = computed<readonly QuickPreset[]>(() => {
  const scoped = activeSelection.value !== null;
  const target = scoped ? "this selection" : "this cell";
  return [
    ...(hasCellError.value
      ? [
          {
            id: "fix" as const,
            label: "Fix",
            prompt: scoped
              ? "Fix the error in this selection and re-run the cell."
              : "Fix the error in this cell and re-run it.",
            tone: "err" as const,
          },
        ]
      : []),
    {
      id: "refactor",
      label: "Refactor",
      prompt: `Refactor ${target} for clarity and simplicity.`,
      tone: "default",
    },
    {
      id: "explain",
      label: "Explain",
      prompt: `Explain what ${target} does.`,
      tone: "default",
    },
    {
      id: "types",
      label: "Add types",
      prompt: `Add clear TypeScript types to ${target}.`,
      tone: "default",
    },
  ];
});

const placeholder = computed(() =>
  activeSelection.value !== null ? "Edit these lines" : "Edit this cell",
);

const busy = computed(() => agent.state.running || agent.sending);

onMounted(() => {
  measureFloating();
  void nextTick(() => {
    makeRoom();
    input.value?.focus({ preventScroll: true });
    input.value?.select();
    bar.value?.scrollIntoView({ block: "nearest" });
  });
});

onBeforeUnmount(() => {
  stopTracking();
  if (room !== null) editorPromptSpace(props.cell, null);
});

function toAgentSelection(selection: EditorSelection): AgentSelection {
  return {
    cell: selection.cell,
    startLine: selection.startLine,
    endLine: selection.endLine,
    startCol: selection.startCol,
    endCol: selection.endCol,
    text: selection.text,
  };
}

function restoreCellFocus(): void {
  const cellEl =
    input.value?.closest<HTMLElement>("[data-cell]") ??
    document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
  const returnToEditor = (wasEditing || ui.mode === "edit") && ui.selected === props.cell;
  void nextTick(() => {
    if (returnToEditor && focusEditor(props.cell)) {
      if (ui.mode !== "edit") ui.setMode("edit");
      return;
    }
    const target = cellEl ?? document.querySelector<HTMLElement>(`[data-cell="${props.cell}"]`);
    target?.focus({ preventScroll: true });
  });
}

function widenToCell(): void {
  agent.openInline(props.cell, null);
  void nextTick(() => {
    input.value?.focus({ preventScroll: true });
  });
}

function close(): void {
  restoreCellFocus();
  agent.closeInline();
}

async function submit(): Promise<void> {
  const text = draft.value.trim();
  if (text === "" || busy.value) return;
  const sel = activeSelection.value;
  const ok = await agent.send(
    text,
    sel === null ? { cell: props.cell } : { cell: props.cell, selection: toAgentSelection(sel) },
  );
  if (ok) {
    draft.value = "";
    restoreCellFocus();
  }
}

function applyPreset(preset: QuickPreset): void {
  if (busy.value) return;
  draft.value = preset.prompt;
  if (agent.availableProviders.length > 0) {
    void submit();
  } else {
    input.value?.focus({ preventScroll: true });
  }
}
</script>

<template>
  <Teleport :to="portalTarget" :disabled="!floating">
    <div
      ref="bar"
      data-part="cell-prompt-bar"
      :data-prompt-cell="props.cell"
      :data-floating="floating ? 'true' : undefined"
      :style="floatingStyle"
      :class="[
        'ui:flex ui:flex-col ui:gap-1.5 ui:px-3',
        floating
          ? 'ui:fixed ui:z-(--nimbo-z-overlay) ui:rounded-card ui:border ui:border-agent/45 ui:bg-sheet ui:py-2 ui:shadow-pop ui:has-focus-visible:border-agent/70'
          : 'ui:border-b ui:border-agent/30 ui:bg-agent/5 ui:py-1.5 ui:has-focus-visible:border-agent/60',
      ]"
      @dblclick.stop
      @keydown.stop
    >
      <div class="ui:flex ui:items-center ui:gap-2 ui:min-inline-0">
        <Sparkles class="ui:shrink-0 ui:text-agent ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
        <SelectionPill
          v-if="activeSelection !== null"
          :selection="activeSelection"
          removable
          size="sm"
          @remove="widenToCell"
        />
        <input
          ref="input"
          v-model="draft"
          type="text"
          :aria-label="
            activeSelection !== null
              ? 'Edit selected lines with agent'
              : 'Edit this cell with agent'
          "
          :placeholder="placeholder"
          class="ui:flex-1 ui:border-0 ui:bg-transparent ui:font-sans ui:text-ui ui:text-fg ui:min-inline-0 ui:placeholder:text-muted ui:focus-visible:outline-transparent"
          @keydown.enter.prevent="submit"
          @keydown.escape.prevent="close"
        />
        <button
          type="button"
          aria-label="Run cell prompt"
          :disabled="draft.trim() === '' || busy || agent.availableProviders.length === 0"
          class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:gap-1 ui:rounded-control ui:border-0 ui:bg-agent ui:px-2 ui:py-0.5 ui:text-tiny ui:font-medium ui:text-fill-fg ui:focus-on-fill ui:disabled:opacity-40"
          @click="submit"
        >
          <ArrowUp class="ui:block-3 ui:inline-3" aria-hidden="true" />
          Run
        </button>
        <Tip label="Close cell prompt">
          <button
            type="button"
            aria-label="Close cell prompt"
            class="ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:rounded-control ui:border-0 ui:bg-transparent ui:p-0.5 ui:text-muted ui:hover:text-fg"
            @click="close"
          >
            <X class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </button>
        </Tip>
      </div>

      <div
        v-if="draft.trim() === ''"
        data-part="cell-prompt-presets"
        class="ui:flex ui:flex-wrap ui:items-center ui:gap-1 ui:ps-5.5"
      >
        <button
          v-for="preset in presets"
          :key="preset.id"
          type="button"
          data-part="cell-prompt-preset"
          :data-preset="preset.id"
          :disabled="busy"
          :class="[
            'ui:inline-flex ui:cursor-pointer ui:items-center ui:rounded-control ui:border ui:px-1.5 ui:py-0.5 ui:font-sans ui:text-tiny ui:font-medium ui:disabled:cursor-not-allowed ui:disabled:opacity-40 ui:motion-safe:transition-colors',
            preset.tone === 'err'
              ? 'ui:border-err/35 ui:bg-err-soft ui:text-err-text ui:hover:border-err/60'
              : 'ui:border-border-2 ui:bg-sheet ui:text-fg-2 ui:hover:border-agent/50 ui:hover:text-fg',
          ]"
          @click="applyPreset(preset)"
        >
          {{ preset.label }}
        </button>
      </div>
    </div>
  </Teleport>
</template>
