// Tests selectionSpanOf, the floating CodeMirror selection action pill (Edit/Chat, drag guard,
// readOnly, active completion, mousedown preventDefault), and editorState onSelection blur rule.
import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type EditorSelectionSpan,
  MAX_SELECTION_CHARS,
  selectionAction,
  selectionSpanOf,
} from "./selectionAction.js";
import { editorState, reconfigure } from "./setup.js";

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
});

function mountPillView(
  doc: string,
  options: {
    readonly editShortcut?: string;
    readonly chatShortcut?: string;
    readonly readOnly?: boolean;
    readonly onEdit?: (sel: EditorSelectionSpan) => void;
    readonly onChat?: (sel: EditorSelectionSpan) => void;
    readonly withCompletion?: boolean;
  } = {},
) {
  const extensions = [
    ...(options.readOnly === true ? [EditorState.readOnly.of(true)] : []),
    ...(options.withCompletion === true
      ? [
          autocompletion({
            override: [
              (ctx) => ({
                from: ctx.pos,
                options: [{ label: "alpha" }, { label: "beta" }],
              }),
            ],
          }),
        ]
      : []),
    selectionAction({
      onEdit: options.onEdit,
      onChat: options.onChat,
      editShortcut: options.editShortcut,
      chatShortcut: options.chatShortcut,
    }),
  ];
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions }),
  });
  return view;
}

describe("selectionSpanOf", () => {
  it("returns null for an empty caret and computes 1-based line/col spans for selections", () => {
    const doc = "const a = 1;\nconst b = 2;\nconst c = 3;";
    const empty = EditorState.create({ doc, selection: EditorSelection.cursor(3) });
    expect(selectionSpanOf(empty)).toBeNull();

    // Single-line selection: "a = 1" on line 1 (offsets 6..11)
    const single = EditorState.create({ doc, selection: EditorSelection.range(6, 11) });
    expect(selectionSpanOf(single)).toEqual({
      from: 6,
      to: 11,
      startLine: 1,
      endLine: 1,
      startCol: 7,
      endCol: 12,
      text: "a = 1",
    });

    // Multi-line selection spanning lines 1..3
    const multi = EditorState.create({ doc, selection: EditorSelection.range(0, doc.length) });
    expect(selectionSpanOf(multi)).toEqual({
      from: 0,
      to: doc.length,
      startLine: 1,
      endLine: 3,
      startCol: 1,
      endCol: 13,
      text: doc,
    });

    // Reversed selection (head < anchor) normalizes from <= to
    const reversed = EditorState.create({ doc, selection: EditorSelection.range(11, 6) });
    expect(selectionSpanOf(reversed)).toEqual({
      from: 6,
      to: 11,
      startLine: 1,
      endLine: 1,
      startCol: 7,
      endCol: 12,
      text: "a = 1",
    });
  });

  it("keeps endLine on the selected line when a full-line selection ends at column 0 of the next line", () => {
    const doc = "first line\nsecond line\nthird line";
    // Selecting "first line\n" ends at line 2 col 0 (offset 11).
    const line1 = EditorState.create({ doc, selection: EditorSelection.range(0, 11) });
    expect(selectionSpanOf(line1)).toEqual({
      from: 0,
      to: 11,
      startLine: 1,
      endLine: 1,
      startCol: 1,
      endCol: 11,
      text: "first line\n",
    });
  });

  it("caps selected text cleanly at 50,000 characters", () => {
    const huge = "x".repeat(MAX_SELECTION_CHARS + 500);
    const state = EditorState.create({
      doc: huge,
      selection: EditorSelection.range(0, huge.length),
    });
    const span = selectionSpanOf(state);
    expect(span).not.toBeNull();
    expect(span?.text.length).toBe(MAX_SELECTION_CHARS);
    expect(span?.from).toBe(0);
    expect(span?.to).toBe(huge.length);
  });
});

describe("selectionAction floating pill", () => {
  it("shows Edit and Chat buttons with platform shortcuts on non-empty selection and hides when collapsed", () => {
    const onEdit = vi.fn();
    const onChat = vi.fn();
    const editor = mountPillView("const a = 1;\nconst b = 2;", {
      editShortcut: "Cmd Shift K",
      chatShortcut: "Cmd L",
      onEdit,
      onChat,
    });

    expect(editor.dom.querySelector('[data-part="selection-action"]')).toBeNull();

    editor.dispatch({ selection: EditorSelection.range(0, 12) });
    const pill = editor.dom.querySelector<HTMLElement>('[data-part="selection-action"]');
    expect(pill).not.toBeNull();
    expect(pill?.classList.contains("cm-tooltip")).toBe(true);

    const editBtn = pill?.querySelector<HTMLButtonElement>('[data-action="edit"]');
    const chatBtn = pill?.querySelector<HTMLButtonElement>('[data-action="chat"]');
    expect(editBtn?.textContent).toContain("Edit");
    expect(editBtn?.textContent).toContain("Cmd Shift K");
    expect(chatBtn?.textContent).toContain("Chat");
    expect(chatBtn?.textContent).toContain("Cmd L");

    // Collapsing selection hides the pill.
    editor.dispatch({ selection: EditorSelection.cursor(0) });
    expect(editor.dom.querySelector('[data-part="selection-action"]')).toBeNull();
  });

  it("uses Ctrl shortcut wording on non-Mac platforms", () => {
    const editor = mountPillView("const a = 1;", {
      editShortcut: "Ctrl Shift K",
      chatShortcut: "Ctrl L",
      onEdit: () => undefined,
      onChat: () => undefined,
    });
    editor.dispatch({ selection: EditorSelection.range(0, 5) });
    const pill = editor.dom.querySelector('[data-part="selection-action"]');
    expect(pill?.textContent).toContain("Ctrl Shift K");
    expect(pill?.textContent).toContain("Ctrl L");
  });

  it("suppresses the pill during an active pointer drag and reveals it on pointerup", () => {
    const editor = mountPillView("const a = 1;\nconst b = 2;", {
      editShortcut: "Cmd Shift K",
      chatShortcut: "Cmd L",
      onEdit: () => undefined,
      onChat: () => undefined,
    });

    editor.contentDOM.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    editor.dispatch({ selection: EditorSelection.range(0, 12) });
    expect(editor.dom.querySelector('[data-part="selection-action"]')).toBeNull();

    window.dispatchEvent(new Event("pointerup"));
    expect(editor.dom.querySelector('[data-part="selection-action"]')).not.toBeNull();
  });

  it("hides the pill when readOnly or when an autocomplete popup is active", () => {
    const readOnlyEditor = mountPillView("const a = 1;", {
      readOnly: true,
      onEdit: () => undefined,
      onChat: () => undefined,
    });
    readOnlyEditor.dispatch({ selection: EditorSelection.range(0, 5) });
    expect(readOnlyEditor.dom.querySelector('[data-part="selection-action"]')).toBeNull();
    readOnlyEditor.destroy();

    const compEditor = mountPillView("alpha beta", {
      withCompletion: true,
      onEdit: () => undefined,
      onChat: () => undefined,
    });
    compEditor.dispatch({ selection: EditorSelection.range(0, 5) });
    expect(compEditor.dom.querySelector('[data-part="selection-action"]')).not.toBeNull();

    startCompletion(compEditor);
    expect(compEditor.dom.querySelector('[data-part="selection-action"]')).toBeNull();
  });

  it("calls preventDefault on mousedown and invokes onEdit / onChat with the current selection", () => {
    const onEdit = vi.fn();
    const onChat = vi.fn();
    const editor = mountPillView("const x = 42;\nreturn x;", {
      editShortcut: "Cmd Shift K",
      chatShortcut: "Cmd L",
      onEdit,
      onChat,
    });

    editor.dispatch({ selection: EditorSelection.range(0, 13) });
    const editBtn = editor.dom.querySelector<HTMLButtonElement>('[data-action="edit"]');
    expect(editBtn).not.toBeNull();

    const downEdit = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    editBtn?.dispatchEvent(downEdit);
    expect(downEdit.defaultPrevented).toBe(true);

    // Pointerdown on the pill itself must not hide it before click fires.
    editBtn?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(editor.dom.querySelector('[data-part="selection-action"]')).not.toBeNull();

    editBtn?.click();
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith({
      from: 0,
      to: 13,
      startLine: 1,
      endLine: 1,
      startCol: 1,
      endCol: 14,
      text: "const x = 42;",
    });
    expect(editor.dom.querySelector('[data-part="selection-action"]')).toBeNull();

    // Selecting a new range reveals the pill again and Chat invokes onChat.
    editor.dispatch({ selection: EditorSelection.range(14, 23) });
    const chatBtn = editor.dom.querySelector<HTMLButtonElement>('[data-action="chat"]');
    expect(chatBtn).not.toBeNull();

    const downChat = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    chatBtn?.dispatchEvent(downChat);
    expect(downChat.defaultPrevented).toBe(true);

    chatBtn?.click();
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(onChat).toHaveBeenCalledWith({
      from: 14,
      to: 23,
      startLine: 2,
      endLine: 2,
      startCol: 1,
      endCol: 10,
      text: "return x;",
    });
    expect(editor.dom.querySelector('[data-part="selection-action"]')).toBeNull();
  });
});

describe("editorState selection tracking and blur rule", () => {
  it("emits onSelection on selection/doc changes, clears on collapse, and never clears on blur", () => {
    const selections: (EditorSelectionSpan | null)[] = [];
    const onBlur = vi.fn();
    const { state, parts } = editorState("const a = 1;\nconst b = 2;", {
      language: "code",
      wordWrap: false,
      label: "Cell 1 source",
      readOnly: false,
      tabSize: 2,
      words: () => [],
      suggest: () => ({ typing: false, triggerCharacters: false }),
      onChange: () => undefined,
      onFocus: () => undefined,
      onBlur,
      onLeave: () => undefined,
      onSelection: (sel) => {
        selections.push(sel);
      },
      onEditSelection: () => undefined,
      onChatSelection: () => undefined,
    });
    view = new EditorView({ parent: document.body, state });

    view.focus();
    view.dispatch({ selection: EditorSelection.range(0, 12) });
    expect(selections.at(-1)).toEqual({
      from: 0,
      to: 12,
      startLine: 1,
      endLine: 1,
      startCol: 1,
      endCol: 13,
      text: "const a = 1;",
    });
    expect(view.dom.querySelector('[data-part="selection-action"]')).not.toBeNull();

    // Blur must NOT emit null for onSelection, though the floating pill hides.
    const countBeforeBlur = selections.length;
    view.contentDOM.blur();
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(selections.length).toBe(countBeforeBlur);
    expect(view.dom.querySelector('[data-part="selection-action"]')).toBeNull();

    // Reconfiguring readOnly while selected keeps pill hidden even when refocused.
    view.dispatch(reconfigure.readOnly(parts, true));
    view.focus();
    expect(view.dom.querySelector('[data-part="selection-action"]')).toBeNull();

    // Collapsing selection emits null (blur first because happy-dom fires selectionchange synchronously on collapse).
    view.contentDOM.blur();
    view.dispatch({ selection: EditorSelection.cursor(0) });
    expect(selections.at(-1)).toBeNull();
  });
});
