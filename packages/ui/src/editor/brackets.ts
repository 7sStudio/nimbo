// Bracket pairs and indent guides in a code cell: each bracket takes one of three colours by its depth; each enclosing
// multiline block (and any leading indent level) draws a continuous full-line-height 1px vertical guide tinted with its
// depth's bracket colour, and the active block's guide switches to the full accent colour while the editor is focused.
// Brackets come from the grammar's own tokens, so ones inside strings or comments are never counted.
import { indentUnit, syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { countColumn } from "@codemirror/state";
import type { DecorationSet, EditorView, ViewUpdate } from "@codemirror/view";
import { Decoration, ViewPlugin } from "@codemirror/view";

const opening: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const closing = new Set([")", "]", "}"]);

/** A matched pair: where its two brackets are, and how deep it sits (0 outermost). */
export type Pair = { readonly open: number; readonly close: number; readonly depth: number };

/** Every bracket of the text by the grammar's tokens, each with its depth, and the pairs they make. */
export function bracketsOf(state: EditorState): {
  readonly marks: readonly { readonly at: number; readonly depth: number }[];
  readonly pairs: readonly Pair[];
} {
  const marks: { at: number; depth: number }[] = [];
  const pairs: Pair[] = [];
  const stack: { readonly at: number; readonly close: string }[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      const name = node.name;
      const close = opening[name];
      if (close !== undefined) {
        marks.push({ at: node.from, depth: stack.length });
        stack.push({ at: node.from, close });
      } else if (closing.has(name)) {
        const top = stack.at(-1);
        if (top?.close === name) stack.pop();
        marks.push({ at: node.from, depth: stack.length });
        if (top?.close === name)
          pairs.push({ open: top.at, close: node.from, depth: stack.length });
      }
    },
  });
  return { marks, pairs };
}

/** The innermost pair around `at` (its brackets included), and the innermost one that spans several lines. */
export function scopeOf(
  state: EditorState,
  pairs: readonly Pair[],
  at: number,
): { readonly pair: Pair | undefined; readonly block: Pair | undefined } {
  const around = pairs
    .filter((pair) => pair.open <= at && at <= pair.close)
    .sort((a, b) => b.depth - a.depth);
  const lineOf = (pos: number) => state.doc.lineAt(pos).number;
  return {
    pair: around[0],
    block: around.find((pair) => lineOf(pair.close) - lineOf(pair.open) > 1),
  };
}

const bracket = [1, 2, 3].map((n) => Decoration.mark({ class: `cm-bracket-${String(n)}` }));
const scoped = Decoration.mark({ class: "cm-scopeBracket" });

type MultilineBlock = {
  readonly pair: Pair;
  readonly first: number;
  readonly last: number;
  readonly column: number;
  readonly tone: number;
};

type GuideSpec = {
  readonly column: number;
  readonly tone: number;
  readonly active: boolean;
};

function leadColumns(text: string, tabSize: number): number {
  return countColumn(/^[\t ]*/u.exec(text)?.[0] ?? "", tabSize);
}

/** Every multiline bracket pair mapped to the interior lines it spans and the column + colour tone of its guide. */
function multilineBlocksOf(state: EditorState, pairs: readonly Pair[]): readonly MultilineBlock[] {
  const blocks: MultilineBlock[] = [];
  for (const pair of pairs) {
    const open = state.doc.lineAt(pair.open);
    const close = state.doc.lineAt(pair.close);
    if (close.number - open.number <= 1) continue;
    blocks.push({
      pair,
      first: open.number + 1,
      last: close.number - 1,
      column: leadColumns(open.text, state.tabSize),
      tone: (pair.depth % 3) + 1,
    });
  }
  blocks.sort((a, b) => a.pair.depth - b.pair.depth);
  return blocks;
}

/** Continuous full-height vertical guides for one line: enclosing multiline bracket blocks (even across blank lines)
 * plus any remaining leading indent stops (e.g. unclosed blocks while typing or brace-less bodies). */
function lineGuidesOf(
  state: EditorState,
  lineNumber: number,
  blocks: readonly MultilineBlock[],
  activeBlock: Pair | undefined,
): readonly GuideSpec[] {
  const byColumn = new Map<number, GuideSpec>();
  for (const block of blocks) {
    if (lineNumber < block.first || lineNumber > block.last) continue;
    const active = block.pair === activeBlock;
    const prev = byColumn.get(block.column);
    // Deeper pair wins at the same column (e.g. `foo({`), unless the outer pair is the active scope.
    if (prev === undefined || active || !prev.active) {
      byColumn.set(block.column, { column: block.column, tone: block.tone, active });
    }
  }
  const line = state.doc.line(lineNumber);
  const unit = Math.max(1, countColumn(state.facet(indentUnit), state.tabSize));
  const lead = leadColumns(line.text, state.tabSize);
  for (let col = 0; col + unit <= lead; col += unit) {
    if (byColumn.has(col)) continue;
    const tone = (Math.floor(col / unit) % 3) + 1;
    byColumn.set(col, { column: col, tone, active: false });
  }
  return [...byColumn.values()].sort((a, b) => a.column - b.column);
}

function guideLineDecoration(guides: readonly GuideSpec[]): Decoration {
  const images: string[] = [];
  const positions: string[] = [];
  let hasActive = false;
  for (const each of guides) {
    const token = each.active
      ? `var(--nimbo-guide-on-${String(each.tone)})`
      : `var(--nimbo-guide-${String(each.tone)})`;
    if (each.active) hasActive = true;
    images.push(`linear-gradient(${token},${token})`);
    positions.push(`${String(each.column)}ch 0`);
  }
  return Decoration.line({
    class: hasActive ? "cm-guided cm-guided-active" : "cm-guided",
    attributes: {
      "data-guides": String(guides.length),
      style: `background-image:${images.join(",")};background-position:${positions.join(",")}`,
    },
  });
}

/** The decorations of the visible lines: brackets coloured, the caret's pair boxed, continuous coloured guides drawn. */
function decorationsOf(view: EditorView): DecorationSet {
  const { state } = view;
  const { marks, pairs } = bracketsOf(state);
  const { pair, block } = scopeOf(state, pairs, state.selection.main.head);
  const ranges: Range<Decoration>[] = marks.map(({ at, depth }) =>
    (bracket[depth % 3] ?? scoped).range(at, at + 1),
  );
  if (pair !== undefined)
    ranges.push(scoped.range(pair.open, pair.open + 1), scoped.range(pair.close, pair.close + 1));
  const blocks = multilineBlocksOf(state, pairs);
  const seen = new Set<number>();
  for (const { from, to } of view.visibleRanges) {
    const start = state.doc.lineAt(from).number;
    const end = state.doc.lineAt(to).number;
    for (let lineNumber = start; lineNumber <= end; lineNumber += 1) {
      if (seen.has(lineNumber)) continue;
      seen.add(lineNumber);
      const guides = lineGuidesOf(state, lineNumber, blocks, block);
      if (guides.length > 0) {
        ranges.push(guideLineDecoration(guides).range(state.doc.line(lineNumber).from));
      }
    }
  }
  return Decoration.set(ranges, true);
}

/** Colours the brackets, draws continuous depth-coloured indent guides and highlights the caret's active scope. */
export const bracketsAndGuides = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorationsOf(view);
    }
    update(update: ViewUpdate): void {
      const parsed = syntaxTree(update.state) !== syntaxTree(update.startState);
      if (update.docChanged || update.selectionSet || update.viewportChanged || parsed)
        this.decorations = decorationsOf(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
