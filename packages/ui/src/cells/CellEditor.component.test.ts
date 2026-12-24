// CellEditor off-screen CodeMirror recycling: mounts inside the 1200px band, caches rendered height in rem before
// destroying off-screen views, refuses to recycle active/focused/pending/divergent editors, and remounts cleanly.
import { undo } from "@codemirror/commands";
import type { Diagnostic } from "@jsnb/core";
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, reactive } from "vue";

import { viewOf } from "../editor/language/host";
import type { NamedValue } from "../editor/lineValues";
import type { AgentLines, EditorLanguage } from "../editor/setup";
import { expectUndoable, focusEditor, hasEditor, typeInto } from "../store/typed";
import type { Caret } from "../store/ui";
import CellEditor from "./CellEditor.vue";
import {
  canRecycleEditor,
  measureHeightRem,
  placeholderMinBlockSize,
  RECYCLE_ROOT_MARGIN,
} from "./useEditorRecycling";

type ObserverRecord = {
  readonly callback: IntersectionObserverCallback;
  readonly options: IntersectionObserverInit | undefined;
  readonly targets: Set<Element>;
  disconnected: boolean;
  trigger: (target: Element, isIntersecting: boolean) => void;
};

const observers: ObserverRecord[] = [];

class FakeIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin: string;
  readonly scrollMargin = "0px";
  readonly thresholds: readonly number[] = [0];
  private readonly record: ObserverRecord;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.rootMargin = options?.rootMargin ?? "0px";
    const targets = new Set<Element>();
    const record: ObserverRecord = {
      callback,
      options,
      targets,
      disconnected: false,
      trigger: (target, isIntersecting) => {
        if (record.disconnected || !targets.has(target)) return;
        const rect = target.getBoundingClientRect();
        const entry: IntersectionObserverEntry = {
          boundingClientRect: rect,
          intersectionRatio: isIntersecting ? 1 : 0,
          intersectionRect: rect,
          isIntersecting,
          rootBounds: null,
          target,
          time: performance.now(),
        };
        callback([entry], this);
      },
    };
    this.record = record;
    observers.push(record);
  }

  observe(target: Element): void {
    this.record.targets.add(target);
  }

  unobserve(target: Element): void {
    this.record.targets.delete(target);
  }

  disconnect(): void {
    this.record.disconnected = true;
    this.record.targets.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

type EditorProps = {
  source: string;
  language: EditorLanguage;
  wordWrap: boolean;
  label: string;
  readOnly: boolean;
  tabSize: number;
  editing: boolean;
  caret: Caret;
  pending: boolean;
  syntax: null;
  failedLine?: number | null;
  words: () => readonly [];
  suggest: () => { readonly typing: boolean; readonly triggerCharacters: boolean };
  lineValues?: ReadonlyMap<string, NamedValue>;
  agentLines?: AgentLines | null;
  cell?: string;
  diagnostics?: readonly Diagnostic[] | null;
};

function mountEditor(overrides: Partial<EditorProps> = {}) {
  const changes: string[] = [];
  const state = reactive<EditorProps>({
    source: "const x = 1;\nconst y = 2;",
    language: "code",
    wordWrap: false,
    label: "Cell 1 source",
    readOnly: false,
    tabSize: 2,
    editing: false,
    caret: null,
    pending: false,
    syntax: null,
    words: () => [],
    suggest: () => ({ typing: false, triggerCharacters: false }),
    ...overrides,
  });
  const Host = defineComponent({
    setup() {
      return () =>
        h(CellEditor, {
          ...state,
          onChange: (text: string) => {
            changes.push(text);
          },
        });
    },
  });
  const wrapper = mount(Host, { attachTo: document.body });
  const host = wrapper.find<HTMLElement>('[data-part="editor"]').element;
  return { wrapper, state, host, changes };
}

function stubHeight(element: Element, height: number): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: height,
    right: 600,
    width: 600,
    height,
    toJSON: () => ({}),
  });
}

describe("useEditorRecycling helpers", () => {
  it("allows recycling only when mounted, idle, unfocused, clean, and synced with source", () => {
    const safe = {
      mounted: true,
      editing: false,
      focused: false,
      pending: false,
      docText: "const a = 1;",
      source: "const a = 1;",
    };
    expect(canRecycleEditor(safe)).toBe(true);
    expect(canRecycleEditor({ ...safe, mounted: false })).toBe(false);
    expect(canRecycleEditor({ ...safe, editing: true })).toBe(false);
    expect(canRecycleEditor({ ...safe, focused: true })).toBe(false);
    expect(canRecycleEditor({ ...safe, pending: true })).toBe(false);
    expect(canRecycleEditor({ ...safe, docText: "const a = 2;" })).toBe(false);
  });

  it("measures element height in rem and formats placeholder minBlockSize", () => {
    const div = document.createElement("div");
    stubHeight(div, 160);
    expect(measureHeightRem(div, 16)).toBe(10);
    expect(measureHeightRem(div, 20)).toBe(8);
    expect(measureHeightRem(null, 16)).toBeNull();
    expect(measureHeightRem(div, 0)).toBeNull();

    stubHeight(div, 0);
    expect(measureHeightRem(div, 16)).toBeNull();

    expect(placeholderMinBlockSize(false, 10)).toEqual({ minBlockSize: "10rem" });
    expect(placeholderMinBlockSize(true, 10)).toBeUndefined();
    expect(placeholderMinBlockSize(false, null)).toBeUndefined();
  });
});

describe("CellEditor off-screen recycling", () => {
  beforeEach(() => {
    observers.length = 0;
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("mounts on intersect, recycles with cached rem height when off-screen, and remounts with source intact", async () => {
    const cell = "c_recycle_basic";
    const { wrapper, state, host } = mountEditor({ cell });
    const observer = observers[0];
    expect(observer).toBeDefined();
    expect(observer?.options?.rootMargin).toBe(RECYCLE_ROOT_MARGIN);
    expect(observer?.targets.has(host)).toBe(true);

    // Before intersecting: placeholder only, no CodeMirror.
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(wrapper.find('[data-part="editor-placeholder"]').exists()).toBe(true);
    expect(viewOf(cell)).toBeUndefined();

    // Enter viewport band -> CodeMirror mounts and loads grammar.
    observer?.trigger(host, true);
    await nextTick();
    const firstView = viewOf(cell);
    expect(firstView).toBeDefined();
    expect(firstView?.state.doc.toString()).toBe(state.source);
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(wrapper.find('[data-part="editor-placeholder"]').exists()).toBe(false);
    await vi.waitFor(() => {
      expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBe("code");
    });

    // Leave viewport band -> caches height in rem, destroys CodeMirror, keeps observing.
    stubHeight(host, 192);
    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(wrapper.find('[data-part="editor-placeholder"]').exists()).toBe(true);
    expect(wrapper.find('[data-part="editor-placeholder"]').text()).toBe(state.source);
    expect(viewOf(cell)).toBeUndefined();
    expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBeUndefined();
    expect(host.style.minBlockSize).toBe("12rem");
    expect(observer?.disconnected).toBe(false);
    expect(observer?.targets.has(host)).toBe(true);

    // Re-enter viewport band -> remounts fresh CodeMirror, clears inline minBlockSize, restores source + grammar.
    observer?.trigger(host, true);
    await nextTick();
    const secondView = viewOf(cell);
    expect(secondView).toBeDefined();
    expect(secondView).not.toBe(firstView);
    expect(secondView?.state.doc.toString()).toBe(state.source);
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(wrapper.find('[data-part="editor-placeholder"]').exists()).toBe(false);
    expect(host.style.minBlockSize).toBe("");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBe("code");
    });

    wrapper.unmount();
    expect(observer?.disconnected).toBe(true);
    expect(viewOf(cell)).toBeUndefined();
    expect(hasEditor(cell)).toBe(false);
  });

  it("refuses to recycle while editing is true, and recycles once editing ends off-screen", async () => {
    const cell = "c_recycle_editing";
    const { wrapper, state, host } = mountEditor({ cell, editing: true });
    await nextTick();
    const observer = observers[0];
    expect(observer?.targets.has(host)).toBe(true);
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)).toBeDefined();

    // Scroll off-screen while editing: must stay mounted.
    stubHeight(host, 128);
    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)).toBeDefined();

    // Blur and leave edit mode while still off-screen: now recycles cleanly.
    const view = viewOf(cell);
    view?.contentDOM.blur();
    state.editing = false;
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(viewOf(cell)).toBeUndefined();
    expect(host.style.minBlockSize).toBe("8rem");

    wrapper.unmount();
  });

  it("refuses to recycle while pending is true, and recycles once the draft flushes", async () => {
    const cell = "c_recycle_pending";
    const { wrapper, state, host } = mountEditor({ cell });
    const observer = observers[0];
    observer?.trigger(host, true);
    await nextTick();
    expect(viewOf(cell)).toBeDefined();

    state.pending = true;
    await nextTick();
    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)).toBeDefined();

    // Draft flushed -> pending becomes false while still off-screen -> recycles.
    state.pending = false;
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(viewOf(cell)).toBeUndefined();

    wrapper.unmount();
  });

  it("refuses to recycle while the editor has focus, and recycles on blur off-screen", async () => {
    const cell = "c_recycle_focus";
    const { wrapper, host } = mountEditor({ cell });
    const observer = observers[0];
    observer?.trigger(host, true);
    await nextTick();

    expect(focusEditor(cell)).toBe(true);
    const view = viewOf(cell);
    expect(view?.hasFocus).toBe(true);

    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)).toBe(view);

    view?.contentDOM.blur();
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(viewOf(cell)).toBeUndefined();

    wrapper.unmount();
  });

  it("refuses to recycle when the document text diverges from props.source", async () => {
    const cell = "c_recycle_divergent";
    const { wrapper, state, host } = mountEditor({ cell });
    const observer = observers[0];
    observer?.trigger(host, true);
    await nextTick();

    const view = viewOf(cell);
    expect(view).toBeDefined();
    view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "const z = 99;" } });
    expect(view?.state.doc.toString()).toBe("const z = 99;");

    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)).toBe(view);

    // Once props.source catches up, recycling proceeds safely.
    state.source = "const z = 99;";
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);
    expect(viewOf(cell)).toBeUndefined();

    wrapper.unmount();
  });

  it("remounts immediately on pointerdown or typed-editor write and clears stale height on off-screen source change", async () => {
    const cell = "c_recycle_demand";
    const { wrapper, state, host, changes } = mountEditor({ cell });
    const observer = observers[0];

    observer?.trigger(host, true);
    await nextTick();
    stubHeight(host, 160);
    observer?.trigger(host, false);
    await nextTick();
    expect(host.style.minBlockSize).toBe("10rem");

    // Source changes while recycled -> stale cached height is cleared so a shortened cell can shrink.
    state.source = "1";
    await nextTick();
    expect(host.style.minBlockSize).toBe("");
    expect(wrapper.find('[data-part="editor-placeholder"]').text()).toBe("1");

    // Pointerdown mounts immediately.
    await wrapper.find('[data-part="editor"]').trigger("pointerdown");
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)?.state.doc.toString()).toBe("1");

    // Recycle again, then verify typed-editor write remounts and emits change.
    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);

    expect(typeInto(cell, "const next = 42;")).toBe(true);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)?.state.doc.toString()).toBe("const next = 42;");
    expect(changes.at(-1)).toBe("const next = 42;");

    wrapper.unmount();
  });

  it("restores failedLine, agentLines, lineValues, and diagnostics after recycling and remounting", async () => {
    const cell = "c_recycle_decorations";
    const { wrapper, state, host } = mountEditor({
      cell,
      failedLine: 2,
      agentLines: {
        lines: [1],
        review: {
          changes: [{ line: 1, removed: ["const was = 1;"], added: ["first"] }],
          decide: null,
          hints: { keep: "", undo: "" },
        },
      },
      lineValues: new Map([["x", { name: "x", text: "1", full: "1" }]]),
      diagnostics: [
        {
          code: 2304,
          severity: "error",
          message: "Cannot find name 'y'.",
          source: "ts",
          range: { start: { line: 1, character: 6 }, end: { line: 1, character: 7 } },
        },
      ],
    });
    const observer = observers[0];

    observer?.trigger(host, true);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);

    // Recycle off-screen, then remount back into view.
    observer?.trigger(host, false);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(false);

    observer?.trigger(host, true);
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    expect(viewOf(cell)?.state.doc.toString()).toBe(state.source);
    await vi.waitFor(() => {
      expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBe("code");
      expect(wrapper.find(".cm-lintRange-error").exists()).toBe(true);
    });
    expect(wrapper.find(".cm-failedLine").exists()).toBe(true);
    expect(wrapper.find('[data-agent-line="1"]').exists()).toBe(true);

    wrapper.unmount();
  });

  it("preserves undo history and cursor selection across off-screen recycle, and invalidates snapshot on external source change", async () => {
    const cell = "c_recycle_history";
    const { wrapper, state, host } = mountEditor({ cell, source: "const a = 1;" });
    const observer = observers[0];

    observer?.trigger(host, true);
    await nextTick();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBe("code");
    });

    const firstView = viewOf(cell);
    expect(firstView).toBeDefined();
    if (firstView === undefined) return;
    // User edits text and places selection at offset 12, then props.source catches up.
    firstView.dispatch({
      changes: { from: 10, to: 11, insert: "42" },
      selection: { anchor: 12 },
    });
    state.source = "const a = 42;";
    await nextTick();

    // Recycle off-screen, then remount back into view.
    observer?.trigger(host, false);
    await nextTick();
    expect(viewOf(cell)).toBeUndefined();

    observer?.trigger(host, true);
    await nextTick();
    const secondView = viewOf(cell);
    expect(secondView).toBeDefined();
    if (secondView === undefined) return;
    // Cached grammar applied synchronously on remount (zero unhighlighted flash).
    expect(wrapper.find('[data-part="editor"]').attributes("data-grammar")).toBe("code");
    // Selection survived recycle.
    expect(secondView.state.selection.main.head).toBe(12);
    // Cmd+Z undo history survived recycle!
    expect(undo(secondView)).toBe(true);
    expect(secondView.state.doc.toString()).toBe("const a = 1;");

    // External source change while recycled invalidates the saved snapshot cleanly.
    state.source = "const a = 1;";
    await nextTick();
    observer?.trigger(host, false);
    await nextTick();
    state.source = "const external = 99;";
    await nextTick();
    observer?.trigger(host, true);
    await nextTick();
    const thirdView = viewOf(cell);
    expect(thirdView?.state.doc.toString()).toBe("const external = 99;");
    expect(thirdView !== undefined && undo(thirdView)).toBe(false);

    wrapper.unmount();
  });

  it("matches wordWrap and trailing-newline blank line height on the editor placeholder", async () => {
    const { wrapper } = mountEditor({
      cell: "c_recycle_placeholder",
      source: "const line = 1;\n",
      wordWrap: true,
    });
    await nextTick();

    const pre = wrapper.get('[data-part="editor-placeholder"]');
    expect(pre.classes()).toContain("ui:whitespace-pre-wrap");
    expect(pre.classes()).toContain("ui:wrap-break-word");
    expect(pre.element.textContent).toBe("const line = 1;\n ");
    wrapper.unmount();
  });
});

describe("an agent's edit in the code", () => {
  const hints = { keep: "Keep Change", undo: "Undo Change" };

  it("shows each change's lines before, with buttons of its own", async () => {
    const cell = "c_review";
    const decide = vi.fn();
    const changes = [
      { line: 1, removed: ["old one"], added: ["new one"] },
      { line: 3, removed: ["gone"], added: [] },
    ];
    const { wrapper, state } = mountEditor({
      cell,
      source: "new one\nkept",
      editing: true,
      agentLines: { lines: [1, 2], review: { changes, decide, hints } },
    });
    await nextTick();
    expect(wrapper.findAll(".cm-reviewRemoved").map((el) => el.text())).toEqual([
      "old one",
      "gone",
    ]);
    expect(wrapper.findAll(".cm-reviewAdded").map((el) => el.text())).toEqual(["new one"]);
    await wrapper.findAll('[data-part="review-undo"]').at(1)?.trigger("click");
    await wrapper.findAll('[data-part="review-keep"]').at(0)?.trigger("click");
    expect(decide.mock.calls).toEqual([
      [3, "undo"],
      [1, "keep"],
    ]);

    // a page that cannot write shows the changes only
    state.agentLines = { lines: [1, 2], review: { changes, decide: null, hints } };
    await nextTick();
    expect(wrapper.findAll(".cm-reviewRemoved")).toHaveLength(2);
    expect(wrapper.find('[data-part="review-keep"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("lets the editor's undo take back a change undone, and only that", async () => {
    const cell = "c_review_undo";
    const { wrapper, state, changes } = mountEditor({ cell, source: "agent", editing: true });
    await nextTick();
    const view = viewOf(cell);
    if (view === undefined) throw new Error("no editor");
    state.source = "agent again";
    await nextTick();
    expect(undo(view)).toBe(false);

    expectUndoable(cell, "mine");
    state.source = "mine";
    await nextTick();
    expect(view.state.doc.toString()).toBe("mine");
    expect(changes).toEqual([]);
    expect(undo(view)).toBe(true);
    expect(changes).toEqual(["agent again"]);
    wrapper.unmount();
  });
});
