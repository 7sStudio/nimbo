// The actions on each change of a file's diff, as VS Code's diff editor offers them in its gutter: Stage Change and
// Discard Change on the working tree's diff, Unstage Change on the index's. A gutter of the new side holds them at each
// chunk's first line, shown while the pointer is over the editor; a click sends the chunk's lines on both sides, which
// the daemon turns into the hunk it stages.
import { getChunks, getOriginalDoc } from "@codemirror/merge";
import type { Extension, Text } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { EditorView as View, gutter, GutterMarker } from "@codemirror/view";
import { Minus, Plus, Undo2 } from "@lucide/vue";
import type { Component } from "vue";
import { h, render } from "vue";

/** Line numbers from 1, both ends included. */
type LineSpan = { readonly from: number; readonly to: number };

/** A chunk's lines: those it removes from the old side and those it adds on the new one. */
export type ChunkLines = { readonly before?: LineSpan; readonly after?: LineSpan };

export type ChunkAction = {
  readonly id: string;
  readonly label: string;
  readonly icon: "stage" | "unstage" | "discard";
};

export type ChunkActions = {
  readonly items: readonly ChunkAction[];
  readonly run: (id: string, lines: ChunkLines) => void;
};

const icons: Readonly<Record<ChunkAction["icon"], Component>> = {
  stage: Plus,
  unstage: Minus,
  discard: Undo2,
};

const span = (doc: Text, from: number, to: number, end: number): LineSpan | undefined =>
  to > from ? { from: doc.lineAt(from).number, to: doc.lineAt(end).number } : undefined;

class ActionsMarker extends GutterMarker {
  constructor(
    readonly lines: ChunkLines,
    readonly actions: ChunkActions,
  ) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return (
      other instanceof ActionsMarker &&
      JSON.stringify(other.lines) === JSON.stringify(this.lines) &&
      other.actions === this.actions
    );
  }

  override toDOM(): Node {
    const box = document.createElement("span");
    box.className = "cm-chunkActions-box";
    for (const action of this.actions.items) {
      const button = document.createElement("button");
      button.type = "button";
      button.title = action.label;
      button.setAttribute("aria-label", action.label);
      button.dataset.chunkAction = action.id;
      render(h(icons[action.icon], { "aria-hidden": "true" }), button);
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      button.addEventListener("click", () => {
        this.actions.run(action.id, this.lines);
      });
      box.append(button);
    }
    return box;
  }
}

const theme = View.theme({
  // the gutters' fixed width holds the line numbers alone: the actions widen them
  "&.cm-editor .cm-gutters": { inlineSize: "auto" },
  "&.cm-editor .cm-lineNumbers": { minInlineSize: "var(--nimbo-cell-gutter)" },
  ".cm-chunkActions .cm-gutterElement": { display: "flex", alignItems: "flex-start" },
  ".cm-chunkActions-box": { display: "flex", gap: "0.125rem", visibility: "hidden" },
  "&:hover .cm-chunkActions-box, .cm-chunkActions-box:focus-within": { visibility: "visible" },
  ".cm-chunkActions-box button": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    inlineSize: "1.125rem",
    blockSize: "1.125rem",
    padding: "0",
    border: "0",
    borderRadius: "0.25rem",
    background: "transparent",
    color: "var(--nimbo-muted)",
    cursor: "pointer",
  },
  ".cm-chunkActions-box button:hover": {
    background: "var(--nimbo-surface-2)",
    color: "var(--nimbo-fg)",
  },
  ".cm-chunkActions-box button svg": { inlineSize: "0.75rem", blockSize: "0.75rem" },
});

/** The actions gutter of the new side: `original` is the old side's text (the merge view's other editor, or the
 * unified view's original). */
export function chunkActions(
  actions: ChunkActions,
  original: (view: EditorView) => Text,
): Extension {
  return [
    gutter({
      class: "cm-chunkActions",
      markers: (view) => {
        const chunks = getChunks(view.state)?.chunks ?? [];
        const old = original(view);
        const doc = view.state.doc;
        const markers = chunks.map((chunk) => {
          const before = span(old, chunk.fromA, chunk.toA, chunk.endA);
          const after = span(doc, chunk.fromB, chunk.toB, chunk.endB);
          const lines = { ...(before ? { before } : {}), ...(after ? { after } : {}) };
          const at = doc.lineAt(Math.min(chunk.fromB, doc.length)).from;
          return new ActionsMarker(lines, actions).range(at);
        });
        return RangeSet.of(markers, true);
      },
    }),
    theme,
  ];
}

/** The unified view's old side. */
export const unifiedOriginal = (view: EditorView): Text => getOriginalDoc(view.state);
