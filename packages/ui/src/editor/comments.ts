// The editor's comment commands as VS Code has them: Add Line Comment comments every line the selection touches even
// when it is already commented, Remove Line Comment takes a line comment off where there is one, and a language with
// block comments only (markdown's <!-- -->) wraps or unwraps the selected lines instead.
import {
  blockComment,
  blockUncomment,
  lineUncomment,
  toggleBlockComment,
  toggleComment,
} from "@codemirror/commands";
import type { ChangeSpec, EditorState, StateCommand, Transaction } from "@codemirror/state";
import { EditorSelection } from "@codemirror/state";
import type { Command } from "@codemirror/view";

import type { EditorAction } from "../commands/command.js";

type Tokens = {
  readonly line?: string;
  readonly block?: { readonly open: string; readonly close: string };
};

const indentOf = (text: string): number => text.length - text.trimStart().length;

const tokensAt = (state: EditorState, pos: number): Tokens =>
  state.languageDataAt<Tokens>("commentTokens", pos, 1)[0] ?? {};

/** Each selection range's lines: from the first line's text to the last line's end. A range that ends at a line's
 * start leaves that line out. */
function lineRanges(state: EditorState): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from);
    let last = state.doc.lineAt(range.to);
    if (last.number > first.number && last.from === range.to) last = state.doc.lineAt(range.to - 1);
    const previous = ranges.at(-1);
    if (previous !== undefined && previous.to >= first.from) previous.to = last.to;
    else ranges.push({ from: first.from + indentOf(first.text), to: last.to });
  }
  return ranges;
}

/** Runs a block comment command over the selected lines rather than the selection itself. */
const byLines =
  (command: StateCommand): Command =>
  (view) => {
    const { state } = view;
    const lines = lineRanges(state).map((each) => EditorSelection.range(each.from, each.to));
    const made: Transaction[] = [];
    command({
      state: state.update({ selection: EditorSelection.create(lines) }).state,
      dispatch: (tr) => made.push(tr),
    });
    const [tr] = made;
    if (tr === undefined) return false;
    view.dispatch({ changes: tr.changes, selection: state.selection.map(tr.changes, 1) });
    return true;
  };

/** The token and indent to put on each line: every touched line with text, or the one line a range touches. */
function lineChanges(state: EditorState): ChangeSpec[] | undefined {
  const changes: ChangeSpec[] = [];
  let seen = -1;
  for (const { from, to } of state.selection.ranges) {
    const token = tokensAt(state, state.doc.lineAt(from).from).line;
    if (token === undefined) return undefined;
    const lines = [];
    for (let pos = from; pos <= to;) {
      const line = state.doc.lineAt(pos);
      if (line.from > seen && (from === to || to > line.from)) {
        seen = line.from;
        lines.push(line);
      }
      pos = line.to + 1;
    }
    const filled = lines.filter((line) => line.text.trim() !== "");
    const indent = Math.min(...filled.map((line) => indentOf(line.text)));
    for (const line of lines.length === 1 ? lines : filled)
      changes.push({
        from: line.from + (Number.isFinite(indent) ? indent : line.text.length),
        insert: `${token} `,
      });
  }
  return changes;
}

export const addLineComment: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  const changes = lineChanges(state);
  if (changes === undefined) return byLines(blockComment)(view);
  const set = state.changes(changes);
  view.dispatch({ changes: set, selection: state.selection.map(set, 1), userEvent: "input" });
  return true;
};

export const removeLineComment: Command = (view) =>
  lineUncomment(view) || byLines(blockUncomment)(view);

/** Toggle Block Comment; a comment put at bare carets leaves each caret between its marks, ready to type in. */
export const blockCommentToggle: Command = (view) => {
  const { state } = view;
  const made: Transaction[] = [];
  if (!toggleBlockComment({ state, dispatch: (tr) => made.push(tr) })) return false;
  const [tr] = made;
  if (tr === undefined) return false;
  const carets = state.selection.ranges.every((range) => range.empty);
  const open = tokensAt(state, state.selection.main.from).block?.open;
  if (!carets || open === undefined || tr.newDoc.length <= state.doc.length) {
    view.dispatch(tr);
    return true;
  }
  const inside = state.selection.ranges.map((range) =>
    EditorSelection.cursor(tr.changes.mapPos(range.from, -1) + open.length + 1),
  );
  view.dispatch({
    changes: tr.changes,
    selection: EditorSelection.create(inside, state.selection.mainIndex),
    userEvent: "input",
  });
  return true;
};

/** The CodeMirror command behind each of the page's editor commands. */
export const editorActions: Readonly<Record<EditorAction, Command>> = {
  toggleLineComment: toggleComment,
  addLineComment,
  removeLineComment,
  toggleBlockComment: blockCommentToggle,
};
