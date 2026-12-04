// The editor's keys through the page's binding table into a real cell editor: Cmd K Cmd C and Cmd K Cmd U, the chord's
// second key without its modifier, a second key that completes no chord dropped, a rebound key moving the command, and
// Trigger Suggest's keys opening the completion list.
import { autocompletion, closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { resolveKeybindings } from "@jsnb/core";
import type { KeybindingFiles } from "@jsnb/core";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDispatcher } from "../commands/dispatch.js";
import { editorActions } from "../editor/comments.js";
import { grammars } from "../editor/grammars.js";
import { cellOf, showNotebook } from "../fixtures/panels.js";
import { useUiStore } from "../store/ui.js";
import { addTypedEditor } from "../store/typed.js";
import { chordMs, createShortcuts } from "./useShortcuts.js";

let view: EditorView;
let unregister: () => void;
let time = 0;

const shortcuts = (files: KeybindingFiles = { user: [], workspace: [] }) =>
  createShortcuts(createDispatcher(), {
    mac: true,
    now: () => time,
    table: () => resolveKeybindings(files, true).entries,
  });

const press = (handle: ReturnType<typeof shortcuts>, letter: string, metaKey = true) => {
  const event = new KeyboardEvent("keydown", {
    code: `Key${letter.toUpperCase()}`,
    key: letter,
    metaKey,
    cancelable: true,
  });
  Object.defineProperty(event, "target", { value: view.contentDOM });
  return handle(event);
};

const text = () => view.state.doc.toString();

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  time = 0;
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: "a;\nb;",
      extensions: [
        grammars.code,
        autocompletion({
          override: [(context) => ({ from: context.pos, options: [{ label: "alpha" }] })],
          defaultKeymap: false,
        }),
      ],
    }),
  });
  unregister = addTypedEditor("c_1", {
    write: () => undefined,
    run: (action) => editorActions[action](view),
    focus: () => {
      view.focus();
    },
  });
  showNotebook([cellOf("c_1", "a;\nb;")]);
  useUiStore().select("c_1");
  useUiStore().setMode("edit");
});

afterEach(() => {
  unregister();
  view.destroy();
});

describe("the comment chords", () => {
  it("add and remove a line comment with Cmd K Cmd C and Cmd K Cmd U, or Cmd K C and Cmd K U", () => {
    const handle = shortcuts();
    expect(press(handle, "k")).toBe(true);
    expect(press(handle, "c")).toBe(true);
    expect(text()).toBe("// a;\nb;");
    press(handle, "k");
    press(handle, "c", false);
    expect(text()).toBe("// // a;\nb;");
    press(handle, "k");
    press(handle, "u");
    press(handle, "k");
    press(handle, "u", false);
    expect(text()).toBe("a;\nb;");
  });

  it("drop a second key that completes no chord, and leave a key after the window alone", () => {
    const handle = shortcuts();
    press(handle, "k");
    expect(press(handle, "x")).toBe(true);
    press(handle, "k");
    time = chordMs + 1;
    expect(press(handle, "c", false)).toBe(false);
    expect(text()).toBe("a;\nb;");
  });

  it("follow a rebound key: the new one comments, the old one no longer does", () => {
    const handle = shortcuts({
      user: [
        { key: "cmd+k cmd+c", command: "-ui.editor.addLineComment" },
        { key: "cmd+k c", command: "-ui.editor.addLineComment" },
        { key: "cmd+alt+c", command: "ui.editor.addLineComment", when: "notebook && editMode" },
      ],
      workspace: [],
    });
    press(handle, "k");
    press(handle, "c");
    expect(text()).toBe("a;\nb;");
    const event = new KeyboardEvent("keydown", {
      code: "KeyC",
      key: "c",
      metaKey: true,
      altKey: true,
      cancelable: true,
    });
    Object.defineProperty(event, "target", { value: view.contentDOM });
    expect(handle(event)).toBe(true);
    expect(text()).toBe("// a;\nb;");
  });
});

describe("Trigger Suggest", () => {
  const key = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
    Object.defineProperty(event, "target", { value: view.contentDOM });
    return event;
  };

  it("opens the list on Ctrl Space, Cmd I and Alt Esc", () => {
    const handle = shortcuts();
    for (const init of [
      { code: "Space", key: " ", ctrlKey: true },
      { code: "KeyI", key: "i", metaKey: true },
      { code: "Escape", key: "Escape", altKey: true },
    ]) {
      expect(handle(key(init))).toBe(true);
      expect(completionStatus(view.state)).not.toBeNull();
      closeCompletion(view);
    }
  });

  it("follows a rebound key", () => {
    const handle = shortcuts({
      user: [
        { key: "ctrl+space", command: "-ui.editor.triggerSuggest" },
        { key: "cmd+j", command: "ui.editor.triggerSuggest", when: "notebook && editMode" },
      ],
      workspace: [],
    });
    expect(handle(key({ code: "Space", key: " ", ctrlKey: true }))).toBe(false);
    expect(completionStatus(view.state)).toBeNull();
    expect(handle(key({ code: "KeyJ", key: "j", metaKey: true }))).toBe(true);
    expect(completionStatus(view.state)).not.toBeNull();
  });
});
