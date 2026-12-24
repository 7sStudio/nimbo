// The cell editors on the page, by cell id: a revert of an agent's edit goes through the cell's editor when it has one,
// so it is an ordinary edit its undo (⌘Z) takes back, and the page's editor commands (the comment keys) act on the
// edited cell's view, from a key or from the palette.

import type { EditorAction } from "../commands/command.js";

/** Viewport geometry of a selection span and its hosting CodeMirror editor. */
export type SelectionRect = {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly editorLeft: number;
  readonly editorRight: number;
  /** The part of the page the notebook scrolls in, top and bottom. */
  readonly viewTop: number;
  readonly viewBottom: number;
};

type Editor = {
  /** Replaces the text as if the user typed it. */
  readonly write: (text: string) => void;
  /** Runs an editor command on the view and gives the focus back to it; false when it did nothing. */
  readonly run: (action: EditorAction) => boolean;
  /** Gives the focus to the view with the selection it had. */
  readonly focus: () => void;
  /** Viewport rect of `[from, to]` in the cell's editor; null when unavailable or unmounted. */
  readonly selectionRect?: (from: number, to: number) => SelectionRect | null;
  /** Makes room of `height` px above the line holding `at`, the code from there on in view; null takes it back. */
  readonly promptSpace?: (space: { readonly at: number; readonly height: number } | null) => void;
};

const editors = new Map<string, Editor>();

/** Registers the editor of `cell`; the answer unregisters it (a later editor of the same cell is kept). */
export function addTypedEditor(cell: string, editor: Editor): () => void {
  editors.set(cell, editor);
  return () => {
    if (editors.get(cell) === editor) editors.delete(cell);
  };
}

/** Types `text` into the editor of `cell`; false when the page shows no editor for it. */
export function typeInto(cell: string, text: string): boolean {
  const editor = editors.get(cell);
  if (editor === undefined) return false;
  editor.write(text);
  return true;
}

const undoable = new Map<string, string>();

/** The user asked the server for `text` in `cell`: when it comes, the editor's undo can take it back. */
export const expectUndoable = (cell: string, text: string): void => {
  undoable.set(cell, text);
};

/** Whether `text`, come from the server for `cell`, is what the user asked for. */
export function wasExpected(cell: string | undefined, text: string): boolean {
  if (cell === undefined) return false;
  const expected = undoable.get(cell);
  undoable.delete(cell);
  return expected === text;
}

/** True when the page shows an editor for `cell`. */
export const hasEditor = (cell: string): boolean => editors.has(cell);

/** Runs `action` in the editor of `cell`; false when there is none or the command did nothing. */
export const runInEditor = (cell: string, action: EditorAction): boolean =>
  editors.get(cell)?.run(action) ?? false;

/** Focuses the editor of `cell` with its selection; false when the page shows none. */
export function focusEditor(cell: string): boolean {
  const editor = editors.get(cell);
  editor?.focus();
  return editor !== undefined;
}

/** Makes room for a prompt in `cell`'s editor, or takes it back. */
export const editorPromptSpace = (
  cell: string,
  space: { readonly at: number; readonly height: number } | null,
): void => editors.get(cell)?.promptSpace?.(space);

/** Viewport geometry of `[from, to]` in `cell`'s editor; null when unavailable. */
export const editorSelectionRect = (cell: string, from: number, to: number): SelectionRect | null =>
  editors.get(cell)?.selectionRect?.(from, to) ?? null;
