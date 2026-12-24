<!-- CellEditor: one cell's CodeMirror: created once and kept across re-renders, so the caret survives; the cell's source from the store reaches it as a minimal change only while nothing typed here is unsent (an agent's edit); focus follows edit mode, the caret placed at the start or end when it comes from a neighbour cell; the syntax error the last run reported is underlined and the number of the line it failed at marked in the gutter. -->
<script setup lang="ts">
import type { Diagnostic } from "@jsnb/core";
import type { EditorView as View } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { setPromptSpace } from "../editor/promptSpace";
import type { Suggest, Word } from "../editor/completion";
import type { Leave } from "../editor/keymap";
import type { NamedValue } from "../editor/lineValues";
import { setLineValues } from "../editor/lineValues";
import type { SyntaxPlace } from "../editor/lint";
import type {
  AgentLines,
  Compartments,
  EditorLanguage,
  EditorSelectionSpan,
  EditorStateSnapshot,
} from "../editor/setup";
import { markDiagnostics } from "../editor/lint";
import {
  editorState,
  grammarOf,
  reconfigure,
  replaceWith,
  snapshotEditorState,
} from "../editor/setup";
import { editorActions } from "../editor/comments";
import type { EditorAction } from "../commands/command";
import { keysFor, keyWords } from "../keyboard/keymap";
import { addTypedEditor, wasExpected } from "../store/typed";
import { stopReveal } from "./reveal";
import { useEditorLanguage } from "./useEditorLanguage";
import { placeholderMinBlockSize, useEditorRecycling } from "./useEditorRecycling";
import type { Caret } from "../store/ui";

const props = defineProps<{
  source: string;
  language: EditorLanguage;
  wordWrap: boolean;
  label: string;
  readOnly: boolean;
  tabSize: number;
  /** The editor should hold the focus (edit mode on this cell). */
  editing: boolean;
  caret: Caret;
  /** Text typed here and not sent yet: the store's source must not overwrite it. */
  pending: boolean;
  syntax: SyntaxPlace | null;
  /** The line the last run failed at: its number is marked in the gutter until the text changes. */
  failedLine?: number | null;
  words: () => readonly Word[];
  suggest: () => Suggest;
  /** The values its lines may show, by name (editor/lineValues.ts places them); none while the text differs from what
   * ran. */
  lineValues?: ReadonlyMap<string, NamedValue>;
  /** An agent's edit no one reviewed yet: its changes drawn in the code, their numbers violet (none: null or absent). */
  agentLines?: AgentLines | null;
  /** The cell's id: a revert of an agent's edit is typed here and the page's comment keys act here (store/typed.ts);
   * a code cell's language service. */
  cell?: string;
  /** The language service's diagnostics for the cell; null or absent while it gave none. */
  diagnostics?: readonly Diagnostic[] | null;
  /** Platform hint for floating action pill shortcuts (Cmd vs Ctrl). */
  mac?: boolean;
}>();
const emit = defineEmits<{
  change: [text: string];
  focus: [];
  blur: [];
  leave: [edge: Leave];
  caret: [line: number, column: number];
  value: [name: string];
  selection: [selection: EditorSelectionSpan | null];
  editSelection: [selection: EditorSelectionSpan];
  chatSelection: [selection: EditorSelectionSpan];
}>();

/** Kept clear around the prompt when its line is brought into view, in px as measured. */
const promptMargin = 24;
const host = ref<HTMLElement | null>(null);
const cmHost = ref<HTMLElement | null>(null);
/** True once the CodeMirror EditorView has been mounted into `cmHost`. */
const ready = ref(false);
/** The language whose grammar the view has (the editor's data-grammar, which a journey waits for). */
const grammar = ref<EditorLanguage | null>(null);
let view: View | undefined;
let parts: Compartments | undefined;
let unregister: (() => void) | undefined;
const snapshotsByCell = new Map<string, EditorStateSnapshot>();
let localSnapshot: EditorStateSnapshot | undefined;

function readSnapshot(): EditorStateSnapshot | undefined {
  return props.cell === undefined ? localSnapshot : snapshotsByCell.get(props.cell);
}

function saveSnapshot(snapshot: EditorStateSnapshot): void {
  if (props.cell === undefined) localSnapshot = snapshot;
  else snapshotsByCell.set(props.cell, snapshot);
}

function clearSnapshot(): void {
  if (props.cell === undefined) localSnapshot = undefined;
  else snapshotsByCell.delete(props.cell);
}
const language = useEditorLanguage(
  props,
  () => view,
  () => props.diagnostics ?? null,
);
/** The last run's syntax error is underlined: the user's first change to the text clears it (it no longer ran). */
let underlined = false;

/** The failing line's mark in the gutter, like the underline, holds until the text changes. */
let marked = false;

/** What an agent's edit draws, as text: equal for two edits that draw the same. */
const agentKey = (agent: AgentLines | null): string =>
  agent === null
    ? ""
    : JSON.stringify([agent.lines, agent.review.changes, agent.review.decide === null]);

/** Clears the underline and the gutter's mark once the text changed; after the update that reported the change, never
 * inside it. */
function clearSyntax(): void {
  if (underlined) {
    underlined = false;
    if (!language.hasList()) queueMicrotask(() => void markDiagnostics(() => view, null, null));
  }
  if (marked) {
    marked = false;
    queueMicrotask(() => parts && view?.dispatch(reconfigure.failed(parts, null)));
  }
}

/** The selection `caret` asks for: the start or the end, or a match the Search view found (clamped to the text). */
function selectionOf(caret: NonNullable<Caret>, doc: View["state"]["doc"]) {
  if (caret === "start") return { anchor: 0 };
  if (caret === "end") return { anchor: doc.length };
  const line = doc.line(Math.min(Math.max(caret.line, 1), doc.lines));
  const at = (column: number) => line.from + Math.min(Math.max(column, 0), line.length);
  return { anchor: at(caret.from), head: at(caret.to) };
}

function focusAt(caret: Caret): void {
  ensureMounted();
  if (view === undefined) return;
  if (caret !== null) {
    stopReveal();
    view.dispatch({ selection: selectionOf(caret, view.state.doc), scrollIntoView: true });
  }
  if (!view.hasFocus) view.focus();
}

const onValue = (name: string) => {
  emit("value", name);
};
/** What the view tells this component: the edits, the focus, a leave at an edge, the caret. */
const handlers = {
  onChange: (text: string) => {
    emit("change", text);
    clearSyntax();
  },
  onFocus: () => {
    language.focused();
    emit("focus");
  },
  onBlur: () => {
    emit("blur");
    recycling.tryRecycle();
  },
  onLeave: (edge: Leave) => {
    emit("leave", edge);
  },
  onCaret: (line: number, column: number) => {
    emit("caret", line, column);
  },
  onSelection: (selection: EditorSelectionSpan | null) => {
    emit("selection", selection);
  },
  onEditSelection: (selection: EditorSelectionSpan) => {
    emit("editSelection", selection);
  },
  onChatSelection: (selection: EditorSelectionSpan) => {
    emit("chatSelection", selection);
  },
};

function ensureMounted(): void {
  if (view !== undefined || cmHost.value === null) return;
  const saved = readSnapshot();
  if (saved !== undefined && saved.doc !== props.source) clearSnapshot();
  const made = editorState(
    props.source,
    {
      language: props.language,
      wordWrap: props.wordWrap,
      label: props.label,
      readOnly: props.readOnly,
      tabSize: props.tabSize,
      failedLine: props.failedLine ?? null,
      lineValues: props.lineValues ?? new Map(),
      onValue,
      agentLines: props.agentLines ?? null,
      words: props.words,
      suggest: props.suggest,
      editShortcut: () => keyWords(keysFor("ui.agent.inline") ?? "Mod+Shift+K", props.mac),
      chatShortcut: () => keyWords(keysFor("ui.agent.focus") ?? "Mod+L", props.mac),
      ...handlers,
    },
    saved?.doc === props.source ? saved : undefined,
  );
  parts = made.parts;
  grammar.value = made.grammar;
  ready.value = true;
  view = new EditorView({ parent: cmHost.value, state: made.state });
  language.mounted(view, parts.lsp);
  underlined = props.syntax !== null;
  marked = (props.failedLine ?? null) !== null;
  if (made.grammar !== props.language) void applyGrammar(props.language);
}

function unmountView(preserveState = false): void {
  if (view === undefined) return;
  if (preserveState) saveSnapshot(snapshotEditorState(view.state));
  else clearSnapshot();
  language.unmounted();
  view.destroy();
  view = undefined;
  parts = undefined;
  ready.value = false;
  grammar.value = null;
  underlined = false;
  marked = false;
}

const recycling = useEditorRecycling({
  host,
  editing: () => props.editing,
  guard: () => ({
    mounted: view !== undefined,
    editing: props.editing,
    focused: view?.hasFocus === true,
    pending: props.pending,
    docText: view === undefined ? props.source : view.state.doc.toString(),
    source: props.source,
  }),
  mount: () => {
    ensureMounted();
    if (props.editing) focusAt(props.caret);
  },
  unmount: () => {
    unmountView(true);
  },
});

const hostStyle = computed(() =>
  placeholderMinBlockSize(ready.value, recycling.cachedHeightRem.value),
);

const placeholderText = computed(() => {
  if (props.source === "") return " ";
  return props.source.endsWith("\n") ? `${props.source} ` : props.source;
});

onMounted(() => {
  if (props.cell !== undefined)
    unregister = addTypedEditor(props.cell, {
      write: typeIn,
      run,
      focus: () => {
        ensureMounted();
        view?.contentDOM.focus({ preventScroll: true });
      },
      promptSpace: (space) => {
        if (view === undefined) return;
        const effects = [setPromptSpace.of(space)];
        view.dispatch({ effects });
        // the line it stands over comes into view with it: a selection made downwards leaves its first line above
        if (space !== null)
          view.dispatch({
            effects: EditorView.scrollIntoView(Math.min(space.at, view.state.doc.length), {
              y: "nearest",
              yMargin: space.height + promptMargin,
            }),
          });
      },
      selectionRect: (from, to) => {
        if (view === undefined) return null;
        const docLen = view.state.doc.length;
        const safeFrom = Math.max(0, Math.min(from, docLen));
        const safeTo = Math.max(safeFrom, Math.min(to, docLen));
        const start = view.coordsAtPos(safeFrom);
        if (start === null) return null;
        const end = view.coordsAtPos(safeTo) ?? start;
        const hostRect = view.dom.getBoundingClientRect();
        const page = view.dom.closest("#page")?.getBoundingClientRect();
        return {
          top: start.top,
          bottom: Math.max(start.bottom, end.bottom),
          left: start.left,
          right: end.right,
          editorLeft: hostRect.left,
          editorRight: hostRect.right,
          viewTop: page?.top ?? 0,
          viewBottom: page?.bottom ?? window.innerHeight,
        };
      },
    });
  recycling.observe();
});

/** Makes the text `text` as if it were typed: in the editor's undo history and sent as the user's edit (a revert of an
 * agent's edit), unlike the store's text, which replaceWith keeps out of both. */
function typeIn(text: string): void {
  ensureMounted();
  const change = view === undefined ? null : replaceWith(view.state, text);
  if (change !== null)
    view?.dispatch({ changes: change.changes, userEvent: "input.revert", scrollIntoView: true });
}

/** Runs a page command's edit (a comment key, Trigger Suggest) on the view, the focus kept in it. */
function run(action: EditorAction): boolean {
  ensureMounted();
  if (view === undefined) return false;
  const done = editorActions[action](view);
  view.focus();
  return done;
}

/** Loads the grammar of `language` and gives it to the view, unless the view or language changed meanwhile. */
async function applyGrammar(nextLanguage: EditorLanguage): Promise<void> {
  const target = view;
  const targetParts = parts;
  if (target === undefined || targetParts === undefined) return;
  const loaded = await grammarOf(nextLanguage);
  if (view !== target || parts !== targetParts || nextLanguage !== props.language) return;
  target.dispatch(reconfigure.language(targetParts, loaded));
  grammar.value = nextLanguage;
}

// Side effects: the store's source, the settings and the run's syntax error reach the one view as transactions.
watch(
  () => [props.source, props.pending] as const,
  ([source, pending], [previousSource]) => {
    if (view === undefined) {
      if (source !== previousSource) {
        recycling.clearCachedHeight();
        clearSnapshot();
      }
      return;
    }
    if (pending) return;
    const change = replaceWith(view.state, source, wasExpected(props.cell, source));
    if (change !== null) view.dispatch(change);
    recycling.tryRecycle();
  },
);
watch(
  () => props.language,
  (language) => void applyGrammar(language),
);
watch(
  () => props.wordWrap,
  (wrap) => parts && view?.dispatch(reconfigure.wrap(parts, wrap)),
);
watch(
  () => props.label,
  (label) => parts && view?.dispatch(reconfigure.label(parts, label)),
);
watch(
  () => props.readOnly,
  (readOnly) => parts && view?.dispatch(reconfigure.readOnly(parts, readOnly)),
);
watch(
  () => props.tabSize,
  (size) => parts && view?.dispatch(reconfigure.tab(parts, size)),
);
watch(
  () => props.syntax,
  (place) => {
    void language.underline();
    underlined = place !== null;
  },
);
watch(
  () => props.failedLine ?? null,
  (line) => {
    if (parts !== undefined) view?.dispatch(reconfigure.failed(parts, line));
    marked = line !== null;
  },
);
let lastAgentLines: AgentLines | null = props.agentLines ?? null;
watch(
  () => props.agentLines ?? null,
  (next) => {
    if (agentKey(lastAgentLines) === agentKey(next)) return;
    lastAgentLines = next;
    if (parts !== undefined) view?.dispatch(reconfigure.agent(parts, next));
  },
);
watch(
  () => props.lineValues,
  (values) => view?.dispatch({ effects: setLineValues.of(values ?? new Map()) }),
);
// Side effect: edit mode moves the focus into the editor, command mode takes it back to the card.
watch(
  () => [props.editing, props.caret] as const,
  ([editing, caret]) => {
    if (editing) focusAt(caret);
    else {
      if (view?.hasFocus === true) view.contentDOM.closest<HTMLElement>("[data-cell]")?.focus();
      recycling.tryRecycle();
    }
  },
);
onBeforeUnmount(() => {
  recycling.disconnect();
  unregister?.();
  unmountView(false);
  clearSnapshot();
});
</script>

<template>
  <div
    ref="host"
    data-part="editor"
    :data-grammar="grammar ?? undefined"
    :style="hostStyle"
    class="ui:bg-sheet ui:pe-4 ui:pbs-1.75 ui:pbe-2 ui:min-inline-0 ui:group-data-editing/cell:shadow-[inset_0_0_0_1px_var(--nimbo-focus)]"
    @pointerdown="ensureMounted"
  >
    <div ref="cmHost" />
    <pre
      v-if="!ready"
      data-part="editor-placeholder"
      :class="[
        'ui:m-0 ui:overflow-hidden ui:ps-10 ui:font-mono ui:text-code ui:leading-code ui:text-fg-2',
        props.wordWrap ? 'ui:wrap-break-word ui:whitespace-pre-wrap' : 'ui:whitespace-pre',
      ]"
      >{{ placeholderText }}</pre>
  </div>
</template>
