// The editor's comment commands as VS Code has them: Add Line Comment comments every line the selection touches even
// when it is already commented, Remove Line Comment takes a line comment off where there is one, and a language with
// block comments only (markdown's <!-- -->) wraps or unwraps the selected lines instead. In a markdown cell a
// JavaScript fence's lines take its own tokens (//), while a selection across a fence and its prose takes markdown's.
import { startCompletion } from "@codemirror/autocomplete";
import {
  blockComment,
  blockUncomment,
  lineUncomment,
  toggleBlockComment,
  toggleComment,
} from "@codemirror/commands";
import { language } from "@codemirror/language";
import type { ChangeSpec, Line, StateCommand, Transaction } from "@codemirror/state";
import { EditorSelection, EditorState, Prec, StateEffect } from "@codemirror/state";
import type { Command } from "@codemirror/view";

import type { EditorAction } from "../commands/command.js";

type Tokens = {
  readonly line?: string;
  readonly block?: { readonly open: string; readonly close: string };
};

const indentOf = (text: string): number => text.length - text.trimStart().length;

const tokensAt = (state: EditorState, pos: number): Tokens =>
  state.languageDataAt<Tokens>("commentTokens", pos, 1)[0] ?? {};

/** The document's own tokens, those of its language rather than of a language nested in it. */
function documentTokens(state: EditorState): Tokens {
  const top = state.facet(language);
  for (const data of top === null ? [] : state.facet(top.data)) {
    const tokens: unknown = data.commentTokens;
    if (isTokens(tokens)) return tokens;
  }
  return {};
}

const isTokens = (value: unknown): value is Tokens => typeof value === "object" && value !== null;

/** Every line the selection touches; a range that ends at a line's start leaves that line out. */
function touchedLines(state: EditorState): Line[] {
  const lines = new Map<number, Line>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from);
    let last = state.doc.lineAt(range.to);
    if (last.number > first.number && last.from === range.to) last = state.doc.lineAt(range.to - 1);
    for (let number = first.number; number <= last.number; number += 1)
      lines.set(number, state.doc.line(number));
  }
  return [...lines.values()];
}

const keyOf = (tokens: Tokens): string =>
  [tokens.line ?? "", tokens.block?.open ?? "", tokens.block?.close ?? ""].join(" ");

/** The state the commands read their tokens from: the view's when every touched line with text has the same ones, else
 * one where every position reads the document's own, so a selection across a fence and its prose is wrapped in one
 * <!-- --> that the same selection unwraps again. */
function commentState(state: EditorState): EditorState {
  const lines = touchedLines(state);
  const filled = lines.filter((line) => line.text.trim() !== "");
  const kinds = new Set(
    (filled.length > 0 ? filled : lines).map((line) => keyOf(tokensAt(state, line.from))),
  );
  if (kinds.size <= 1) return state;
  const commentTokens = documentTokens(state);
  return state.update({
    effects: StateEffect.appendConfig.of(
      Prec.highest(EditorState.languageData.of(() => [{ commentTokens }])),
    ),
  }).state;
}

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

/** The transaction `command` makes on `state`, or undefined when it did nothing. */
function madeBy(command: StateCommand, state: EditorState): Transaction | undefined {
  const made: Transaction[] = [];
  command({ state, dispatch: (tr) => made.push(tr) });
  return made[0];
}

/** Runs a block comment command over the selected lines rather than the selection itself. */
const byLines =
  (command: StateCommand): StateCommand =>
  ({ state, dispatch }) => {
    const lines = lineRanges(state).map((each) => EditorSelection.range(each.from, each.to));
    const tr = madeBy(command, state.update({ selection: EditorSelection.create(lines) }).state);
    if (tr === undefined) return false;
    dispatch(state.update({ changes: tr.changes, selection: state.selection.map(tr.changes, 1) }));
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

const addLines: StateCommand = (target) => {
  const { state, dispatch } = target;
  if (state.readOnly) return false;
  const changes = lineChanges(state);
  if (changes === undefined) return byLines(blockComment)(target);
  const set = state.changes(changes);
  dispatch(state.update({ changes: set, selection: state.selection.map(set, 1) }));
  return true;
};

const removeLines: StateCommand = (target) =>
  lineUncomment(target) || byLines(blockUncomment)(target);

/** Toggle Block Comment; a comment put at bare carets leaves each caret between its marks, ready to type in. */
const blockToggle: StateCommand = ({ state, dispatch }) => {
  const tr = madeBy(toggleBlockComment, state);
  if (tr === undefined) return false;
  const carets = state.selection.ranges.every((range) => range.empty);
  const open = tokensAt(state, state.selection.main.from).block?.open;
  if (!carets || open === undefined || tr.newDoc.length <= state.doc.length) {
    dispatch(tr);
    return true;
  }
  const inside = state.selection.ranges.map((range) =>
    EditorSelection.cursor(tr.changes.mapPos(range.from, -1) + open.length + 1),
  );
  dispatch(
    state.update({
      changes: tr.changes,
      selection: EditorSelection.create(inside, state.selection.mainIndex),
    }),
  );
  return true;
};

/** `command` on the view, with the tokens commentState chooses: its changes and selection become the view's. */
const inView =
  (command: StateCommand): Command =>
  (view) => {
    const tr = madeBy(command, commentState(view.state));
    if (tr === undefined) return false;
    view.dispatch({ changes: tr.changes, selection: tr.selection, userEvent: "input" });
    return true;
  };

export const addLineComment = inView(addLines);
export const removeLineComment = inView(removeLines);
export const blockCommentToggle = inView(blockToggle);

/** The CodeMirror command behind each of the page's editor commands. */
export const editorActions: Readonly<Record<EditorAction, Command>> = {
  toggleLineComment: inView(toggleComment),
  addLineComment,
  removeLineComment,
  toggleBlockComment: blockCommentToggle,
  triggerSuggest: startCompletion,
};
