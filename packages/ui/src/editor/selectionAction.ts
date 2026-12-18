// Floating selection action pill above a non-empty CodeMirror selection: Edit (inline prompt)
// and Chat (pin selection to agent panel), guarded against pointer drag flicker and open completions.
import { completionStatus } from "@codemirror/autocomplete";
import type { EditorState, Extension } from "@codemirror/state";
import { StateEffect, StateField } from "@codemirror/state";
import type { EditorView, Tooltip } from "@codemirror/view";
import { EditorView as View, showTooltip, ViewPlugin } from "@codemirror/view";

/** Maximum selected text length carried to the store and agent RPC. */
export const MAX_SELECTION_CHARS = 50_000;

/** Non-empty text selection span within a single editor (0-based offsets, 1-based line/col). */
export type EditorSelectionSpan = {
  readonly from: number;
  readonly to: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly startCol: number;
  readonly endCol: number;
  readonly text: string;
};

/** Callbacks and formatted shortcut labels for the floating selection action pill. */
export type SelectionActionOptions = {
  readonly onEdit?: (selection: EditorSelectionSpan) => void;
  readonly onChat?: (selection: EditorSelectionSpan) => void;
  readonly editShortcut?: string | (() => string);
  readonly chatShortcut?: string | (() => string);
};

/** Computes the 1-based selection span for `state`, or null when the main selection is empty. */
export function selectionSpanOf(state: EditorState): EditorSelectionSpan | null {
  const main = state.selection.main;
  if (main.empty) return null;
  const { from, to } = main;
  const start = state.doc.lineAt(from);
  const rawEnd = state.doc.lineAt(to);
  // A selection ending at column 0 of the next line (e.g. triple-click) ends on the previous line.
  const endPos = to > from && rawEnd.number > start.number && to === rawEnd.from ? to - 1 : to;
  const end = endPos === to ? rawEnd : state.doc.lineAt(endPos);
  const text = state.sliceDoc(from, Math.min(to, from + MAX_SELECTION_CHARS));
  if (text.length === 0) return null;
  return {
    from,
    to,
    startLine: start.number,
    endLine: end.number,
    startCol: from - start.from + 1,
    endCol: endPos - end.from + 1,
    text,
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";

type SvgNodeSpec = readonly [tag: "path" | "circle", attrs: Readonly<Record<string, string>>];

const SPARKLES_NODES: readonly SvgNodeSpec[] = [
  [
    "path",
    {
      d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z",
    },
  ],
  ["path", { d: "M20 2v4" }],
  ["path", { d: "M22 4h-4" }],
  ["circle", { cx: "4", cy: "20", r: "2" }],
];

const CHAT_NODES: readonly SvgNodeSpec[] = [
  [
    "path",
    {
      d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
    },
  ],
  ["path", { d: "M12 8v6" }],
  ["path", { d: "M9 11h6" }],
];

function createIcon(nodes: readonly SvgNodeSpec[]): SVGSVGElement {
  const icon = document.createElementNS(SVG_NS, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("class", "cm-nimboSelectionAction-icon");
  for (const [tag, attrs] of nodes) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) child.setAttribute(name, value);
    icon.append(child);
  }
  return icon;
}

function createActionButton(
  action: "edit" | "chat",
  label: string,
  shortcut: string,
  ariaLabel: string,
  iconNodes: readonly SvgNodeSpec[],
  onClick: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cm-nimboSelectionAction-btn";
  button.dataset.action = action;
  button.setAttribute("aria-label", ariaLabel);

  const labelEl = document.createElement("span");
  labelEl.className = "cm-nimboSelectionAction-label";
  labelEl.textContent = label;

  const kbd = document.createElement("kbd");
  kbd.className = "cm-nimboSelectionAction-kbd";
  kbd.textContent = shortcut;

  button.append(createIcon(iconNodes), labelEl, kbd);
  // Keep focus and text selection inside CodeMirror when pressing a pill button.
  button.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });
  button.addEventListener("click", onClick);
  return button;
}

function resolveShortcut(
  given: string | (() => string) | undefined,
  macFallback: string,
  otherFallback: string,
): string {
  if (typeof given === "function") return given();
  if (given !== undefined) return given;
  const mac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/u.test(navigator.userAgent);
  return mac ? macFallback : otherFallback;
}

function buildPillDom(
  view: EditorView,
  options: SelectionActionOptions,
  hide: () => void,
): HTMLElement {
  const editShortcut = resolveShortcut(options.editShortcut, "Cmd Shift K", "Ctrl Shift K");
  const chatShortcut = resolveShortcut(options.chatShortcut, "Cmd L", "Ctrl L");

  const root = document.createElement("div");
  root.className = "cm-nimboSelectionAction";
  root.dataset.part = "selection-action";
  root.setAttribute("role", "toolbar");
  root.setAttribute("aria-label", "Selection actions");
  root.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });

  if (options.onEdit !== undefined) {
    const onEdit = options.onEdit;
    root.append(
      createActionButton(
        "edit",
        "Edit",
        editShortcut,
        `Edit selection with agent (${editShortcut})`,
        SPARKLES_NODES,
        () => {
          const span = selectionSpanOf(view.state);
          if (span === null) return;
          hide();
          onEdit(span);
        },
      ),
    );
  }

  if (options.onEdit !== undefined && options.onChat !== undefined) {
    const sep = document.createElement("span");
    sep.className = "cm-nimboSelectionAction-sep";
    sep.setAttribute("aria-hidden", "true");
    root.append(sep);
  }

  if (options.onChat !== undefined) {
    const onChat = options.onChat;
    root.append(
      createActionButton(
        "chat",
        "Chat",
        chatShortcut,
        `Add selection to chat (${chatShortcut})`,
        CHAT_NODES,
        () => {
          const span = selectionSpanOf(view.state);
          if (span === null) return;
          hide();
          onChat(span);
        },
      ),
    );
  }

  return root;
}

type PillState = {
  readonly dragging: boolean;
  readonly hidden: boolean;
  readonly tooltip: Tooltip | null;
};

const setDragging = StateEffect.define<boolean>();
const setHidden = StateEffect.define<boolean>();

function canShow(state: EditorState, dragging: boolean, hidden: boolean): boolean {
  return (
    !dragging &&
    !hidden &&
    !state.readOnly &&
    !state.selection.main.empty &&
    completionStatus(state) === null
  );
}

/** Floating Edit / Chat tooltip positioned above the active non-empty selection. */
export function selectionAction(options: SelectionActionOptions): Extension {
  if (options.onEdit === undefined && options.onChat === undefined) return [];

  const tooltipAt = (pos: number): Tooltip => ({
    pos,
    above: true,
    create: (view) => ({
      dom: buildPillDom(view, options, () => {
        view.dispatch({ effects: setHidden.of(true) });
      }),
    }),
  });

  const field = StateField.define<PillState>({
    create(state) {
      return {
        dragging: false,
        hidden: false,
        tooltip: canShow(state, false, false) ? tooltipAt(state.selection.main.from) : null,
      };
    },
    update(value, tr) {
      let dragging = value.dragging;
      let hidden = tr.selection !== undefined ? false : value.hidden;
      for (const effect of tr.effects) {
        if (effect.is(setDragging)) dragging = effect.value;
        else if (effect.is(setHidden)) hidden = effect.value;
      }

      if (!canShow(tr.state, dragging, hidden)) {
        if (value.tooltip === null && dragging === value.dragging && hidden === value.hidden) {
          return value;
        }
        return { dragging, hidden, tooltip: null };
      }

      const pos = tr.state.selection.main.from;
      if (value.tooltip !== null && value.tooltip.pos === pos) {
        if (dragging === value.dragging && hidden === value.hidden) return value;
        return { dragging, hidden, tooltip: value.tooltip };
      }
      return { dragging, hidden, tooltip: tooltipAt(pos) };
    },
    provide: (stateField) => showTooltip.from(stateField, (value) => value.tooltip),
  });

  const dragGuard = ViewPlugin.define((view) => {
    let alive = true;
    let listening = false;
    const ownerWindow = view.dom.ownerDocument.defaultView;

    const endDrag = (): void => {
      if (listening && ownerWindow !== null) {
        ownerWindow.removeEventListener("pointerup", endDrag, true);
        ownerWindow.removeEventListener("pointercancel", endDrag, true);
        listening = false;
      }
      if (!alive) return;
      if (view.state.field(field).dragging) {
        view.dispatch({ effects: setDragging.of(false) });
      }
    };

    const startDrag = (): void => {
      if (!alive) return;
      if (!view.state.field(field).dragging) {
        view.dispatch({ effects: setDragging.of(true) });
      }
      if (!listening && ownerWindow !== null) {
        ownerWindow.addEventListener("pointerup", endDrag, true);
        ownerWindow.addEventListener("pointercancel", endDrag, true);
        listening = true;
      }
    };

    return {
      startDrag,
      destroy(): void {
        alive = false;
        if (listening && ownerWindow !== null) {
          ownerWindow.removeEventListener("pointerup", endDrag, true);
          ownerWindow.removeEventListener("pointercancel", endDrag, true);
          listening = false;
        }
      },
    };
  });

  const domEvents = View.domEventHandlers({
    pointerdown: (event, view) => {
      if (event.target instanceof Element && event.target.closest(".cm-nimboSelectionAction")) {
        return false;
      }
      view.plugin(dragGuard)?.startDrag();
      return false;
    },
    focus: (_event, view) => {
      if (view.state.field(field).hidden) {
        view.dispatch({ effects: setHidden.of(false) });
      }
      return false;
    },
    blur: (_event, view) => {
      if (!view.state.field(field).hidden) {
        view.dispatch({ effects: setHidden.of(true) });
      }
      return false;
    },
    keydown: (event, view) => {
      if (event.key === "Escape" && view.state.field(field).tooltip !== null) {
        view.dispatch({ effects: setHidden.of(true) });
      }
      return false;
    },
  });

  return [field, dragGuard, domEvents];
}
