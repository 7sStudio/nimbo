// An agent's edit read in the code itself: the lines it added on green, the lines it removed over them on red, and on
// each change the buttons that keep or undo that one alone.
import type { ReviewChange } from "@jsnb/core";
import type { EditorState, Extension, Range } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

import { svg } from "./findDom.js";

type Decision = "keep" | "undo";

/** Lucide's check and undo-2 (ISC). */
const icons: Readonly<Record<Decision, string>> = {
  keep: "M20 6 9 17l-5-5",
  undo: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11",
};

export type Review = {
  readonly changes: readonly ReviewChange[];
  /** Keeps or undoes the change a line names; null where the page cannot write. */
  readonly decide: ((line: number, decision: Decision) => void) | null;
  /** The buttons' tooltips: what each does and its key. */
  readonly hints: Readonly<Record<Decision, string>>;
};

const words: Readonly<Record<Decision, string>> = { keep: "Keep", undo: "Undo" };

class ChangeWidget extends WidgetType {
  constructor(
    private readonly change: ReviewChange,
    private readonly review: Review,
    /** Not for a new cell, whose empty line before is no code removed. */
    private readonly removed: readonly string[],
  ) {
    super();
  }
  override eq(other: ChangeWidget): boolean {
    return (
      other.review.decide === this.review.decide &&
      other.change.line === this.change.line &&
      other.removed.join("\n") === this.removed.join("\n")
    );
  }
  override get estimatedHeight(): number {
    return this.removed.length * 20;
  }
  override ignoreEvent(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const root = document.createElement("div");
    root.className = "cm-reviewChange";
    root.dataset.part = "review-change";
    if (this.removed.length > 0) {
      const block = document.createElement("del");
      block.className = "cm-reviewRemoved";
      block.textContent = this.removed.join("\n");
      root.append(block);
    }
    const { decide, hints } = this.review;
    if (decide === null) return root;
    const actions = document.createElement("span");
    actions.className = "cm-reviewActions";
    for (const decision of ["keep", "undo"] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.append(svg(icons[decision]));
      button.title = hints[decision];
      button.dataset.part = `review-${decision}`;
      button.setAttribute(
        "aria-label",
        `${words[decision]} the change at line ${String(this.change.line)}`,
      );
      // the caret and the selection stay where they are
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      button.addEventListener("click", () => {
        decide(this.change.line, decision);
      });
      actions.append(button);
    }
    root.append(actions);
    return root;
  }
}

const added = Decoration.line({ class: "cm-reviewAdded" });
/** An added line the buttons stand on: it wraps before them. */
const addedUnderActions = Decoration.line({ class: "cm-reviewAdded cm-reviewUnder" });

function decorationsOf(state: EditorState, review: Review): DecorationSet {
  const { doc } = state;
  const ranges: Range<Decoration>[] = [];
  for (const change of review.changes) {
    const atEnd = change.line > doc.lines;
    const isNewCell = review.changes.length === 1 && change.removed.join("") === "";
    const removed = isNewCell && change.added.length > 0 ? [] : change.removed;
    const widget = new ChangeWidget(change, review, removed);
    const at = atEnd ? doc.length : doc.line(change.line).from;
    ranges.push(Decoration.widget({ widget, block: true, side: atEnd ? 1 : -1 }).range(at));
    change.added.forEach((_, index) => {
      const line = change.line + index;
      const under = index === 0 && removed.length === 0 && review.decide !== null;
      if (line <= doc.lines)
        ranges.push((under ? addedUnderActions : added).range(doc.line(line).from));
    });
  }
  return Decoration.set(ranges, true);
}

/** The changes of `review` in the code; nothing for none. */
export const reviewOf = (review: Review | null | undefined): Extension =>
  review === null || review === undefined || review.changes.length === 0
    ? []
    : EditorView.decorations.compute(["doc"], (state) => decorationsOf(state, review));
