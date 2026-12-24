// The editor's look: a HighlightStyle that paints CodeMirror's tags with the page's syntax tokens and an editor theme
// on the cell's white, with quiet line numbers, the orange caret and a neutral band on the current line. Both read CSS custom properties, so the theme follows data-theme with
// no rebuild; the code size is --nimbo-editor-size (editor.fontSize), --nimbo-text-code by default. The extras of a cell's editor
// have their rules too: the brackets' three colours and the indent guides, the caret's scope, the find row under the
// header, the completion list under the caret and the values at the lines' ends. Every colour is a page token.
import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

import { hangRules } from "./marks.js";
import { syntaxTokens } from "./syntax.js";
import { languageRules, onDarkLayer } from "./languageTheme.js";

export const editorHighlight = HighlightStyle.define([
  ...syntaxTokens.map(({ tag, token }) => ({ tag, color: `var(--nimbo-${token})` })),
  { tag: tags.heading, color: "var(--nimbo-fg)", fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "var(--nimbo-client)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.monospace, color: "var(--nimbo-str)" },
  { tag: tags.invalid, color: "var(--nimbo-err)" },
]);

/** Brackets by depth, continuous full-line-height coloured indent guides, and the boxed pair of the caret's scope. */
const bracketRules = {
  ".cm-bracket-1, .cm-bracket-1 span": { color: "var(--nimbo-bracket-1)" },
  ".cm-bracket-2, .cm-bracket-2 span": { color: "var(--nimbo-bracket-2)" },
  ".cm-bracket-3, .cm-bracket-3 span": { color: "var(--nimbo-bracket-3)" },
  ".cm-line.cm-guided": {
    backgroundRepeat: "no-repeat",
    backgroundSize: "1px 100%",
  },
  "&.cm-focused .cm-scopeBracket": {
    backgroundColor: "var(--nimbo-well)",
    boxShadow: "0 0 0 1px var(--nimbo-guide-on)",
    borderRadius: "1px",
  },
};

/** A find row's button, as the output viewer's find has them: square, no frame of its own, the secondary ink. */
const findControl = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: "0",
  blockSize: "1.5rem",
  minInlineSize: "1.5rem",
  padding: "0",
  border: "1px solid transparent",
  borderRadius: "var(--nimbo-radius-control)",
  backgroundColor: "transparent",
  color: "var(--nimbo-fg-2)",
  font: "inherit",
  whiteSpace: "nowrap",
  cursor: "pointer",
};

/** The find row: on the header's tone under the header, its fields as the output viewer's find field (the code's white,
 * a --well hairline, the count in a slot the find field always keeps at its end, so the field never moves). */
const findRowRules = {
  ".cm-panels": { backgroundColor: "var(--nimbo-head)", color: "var(--nimbo-fg)", border: "none" },
  ".cm-panels.cm-panels-top": {
    marginBlockStart: "-0.4375rem",
    marginBlockEnd: "0.4375rem",
    marginInlineEnd: "-1rem",
    position: "static",
    border: "none",
  },
  // on a narrow cell the fields give up width first, then the row wraps rather than run past the cell's edge
  ".cm-findRow": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.25rem",
    minBlockSize: "1.875rem",
    paddingBlock: "0.1875rem",
    paddingInlineEnd: "0.625rem",
    color: "var(--nimbo-fg-2)",
    fontFamily: "var(--nimbo-font)",
    fontSize: "0.6875rem",
  },
  ".cm-findRow > .cm-findIcon": {
    inlineSize: "0.8125rem",
    blockSize: "0.8125rem",
    marginInlineStart: "2rem",
    marginInlineEnd: "1.4375rem",
    flexShrink: "0",
    fill: "none",
    stroke: "var(--nimbo-muted)",
    strokeWidth: "2",
  },
  ".cm-findBox": {
    position: "relative",
    display: "flex",
    alignItems: "center",
    flex: "0 1 11rem",
    minInlineSize: "8rem",
  },
  ".cm-findField": {
    boxSizing: "border-box",
    blockSize: "1.375rem",
    // wide enough for "Replace with" at 1512 px with both side panels open
    flex: "0 1 11rem",
    minInlineSize: "5.75rem",
    paddingInline: "0.375rem",
    border: "1px solid var(--nimbo-well)",
    borderRadius: "var(--nimbo-radius-control)",
    backgroundColor: "var(--nimbo-code)",
    color: "var(--nimbo-fg)",
    fontFamily: "var(--nimbo-mono)",
    fontSize: "0.75rem",
    caretColor: "var(--nimbo-fill)",
  },
  ".cm-findBox > .cm-findField": {
    flex: "1 1 auto",
    inlineSize: "100%",
    minInlineSize: "0",
    paddingInlineEnd: "4.5rem",
  },
  ".cm-findField::placeholder": { color: "var(--nimbo-muted)" },
  ".cm-findField[aria-invalid='true']": {
    borderColor: "var(--nimbo-err)",
    outlineColor: "var(--nimbo-err)",
  },
  ".cm-findCount": {
    position: "absolute",
    insetInlineEnd: "0.375rem",
    inlineSize: "4rem",
    overflow: "clip",
    pointerEvents: "none",
    textAlign: "end",
    whiteSpace: "nowrap",
    color: "var(--nimbo-muted)",
    fontFamily: "var(--nimbo-font)",
    fontSize: "0.6875rem",
    fontVariantNumeric: "tabular-nums",
  },
  // the count in words, for a screen reader alone
  ".cm-findSaid": {
    position: "absolute",
    inlineSize: "1px",
    blockSize: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  ".cm-findButton": findControl,
  ".cm-findButton:hover": { backgroundColor: "var(--nimbo-well)", color: "var(--nimbo-fg)" },
  ".cm-findButton[aria-pressed='true']": {
    backgroundColor: "color-mix(in oklch, var(--nimbo-fg) 12%, transparent)",
    color: "var(--nimbo-fg)",
  },
  ".cm-findButton .cm-findIcon": {
    inlineSize: "0.875rem",
    blockSize: "0.875rem",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  ".cm-findText": { paddingInline: "0.375rem", fontWeight: "500" },
  ".cm-findToggles": { display: "inline-flex", gap: "0.125rem" },
  ".cm-findGlyph": { fontFamily: "var(--nimbo-mono)", fontSize: "0.6875rem", lineHeight: "1" },
  ".cm-findToggle-word .cm-findGlyph": {
    textDecoration: "underline",
    textUnderlineOffset: "0.15em",
  },
};

/** The completion list: under the caret, square, the floating layer's dark, a kind icon at each row's start and the
 * typed letters in the accent, as VS Code's suggest widget. */
const completionRules = {
  ".cm-tooltip.cm-nimboComplete": { borderRadius: "0", padding: "0.25rem" },
  ".cm-tooltip.cm-nimboComplete > ul": {
    ...onDarkLayer,
    fontFamily: "var(--nimbo-mono)",
    fontSize: "0.75rem",
    minInlineSize: "16rem",
    maxBlockSize: "12rem",
  },
  ".cm-tooltip.cm-nimboComplete > ul > li": {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    paddingBlock: "0.1875rem",
    paddingInline: "0.5rem",
    lineHeight: "1.3",
  },
  ".cm-tooltip.cm-nimboComplete > ul > li[aria-selected]": {
    backgroundColor: "color-mix(in oklch, var(--nimbo-pop-fg) 14%, transparent)",
    color: "var(--nimbo-pop-fg)",
    fontWeight: "500",
  },

  ".cm-tooltip.cm-nimboComplete .cm-completionMatchedText": {
    textDecoration: "none",
    fontWeight: "600",
    color: "var(--nimbo-client)",
  },
  // the row's signature is in the details pane beside the list, as VS Code has it
  ".cm-tooltip.cm-nimboComplete .cm-completionDetail": { display: "none" },
  ".cm-tooltip.cm-nimboComplete .cm-nimboKind": {
    flex: "none",
    blockSize: "0.875rem",
    inlineSize: "0.875rem",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
};

/** A value at a line's end: quiet grey after the code, a small arrow before it, out of the flow so it never moves the
 * code; each name a button, cut with an ellipsis to the room the editor measures. */
const lineValueRules = {
  ".cm-lineValue": {
    position: "absolute",
    display: "inline-flex",
    alignItems: "center",
    marginInlineStart: "2rem",
    fontSize: "0.75rem",
    lineHeight: "inherit",
    color: "var(--nimbo-muted)",
    whiteSpace: "pre",
    textIndent: "0",
    userSelect: "none",
    overflow: "hidden",
  },
  ".cm-lineValue[data-measured='false'], .cm-lineValue[data-hidden]": { visibility: "hidden" },
  ".cm-lineValue svg": {
    flex: "none",
    marginInlineEnd: "0.375rem",
    inlineSize: "0.6875rem",
    blockSize: "0.6875rem",
    fill: "none",
    stroke: "var(--nimbo-faint)",
    strokeWidth: "2",
  },
  ".cm-lineValue-part": {
    display: "inline-flex",
    minInlineSize: "0",
    flex: "none",
    overflow: "hidden",
  },
  ".cm-lineValue-part[hidden]": { display: "none" },
  ".cm-lineValue-item": {
    minInlineSize: "0",
    flex: "0 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    padding: "0 0.25rem",
    marginInline: "-0.25rem",
    border: "1px solid transparent",
    borderRadius: "var(--nimbo-radius-control)",
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    cursor: "pointer",
  },
  ".cm-lineValue-item:hover": { color: "var(--nimbo-fg)", backgroundColor: "var(--nimbo-well)" },
};

/** Floating selection action pill (selectionAction.ts): Edit and Chat actions above the active selection. */
const selectionActionRules = {
  ".cm-tooltip.cm-nimboSelectionAction": {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.125rem",
    padding: "0.1875rem",
    backgroundColor: "var(--nimbo-pop)",
    color: "var(--nimbo-pop-fg)",
    border: "1px solid color-mix(in oklch, var(--nimbo-pop-fg) 14%, transparent)",
    borderRadius: "var(--nimbo-radius-control)",
    boxShadow: "var(--nimbo-shadow-pop)",
    fontFamily: "var(--nimbo-font)",
    fontSize: "0.75rem",
    lineHeight: "1.2",
    userSelect: "none",
  },
  ".cm-nimboSelectionAction-btn": {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.3125rem",
    paddingBlock: "0.25rem",
    paddingInline: "0.4375rem",
    border: "none",
    borderRadius: "var(--nimbo-radius-control)",
    backgroundColor: "transparent",
    color: "var(--nimbo-pop-fg)",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: "500",
    lineHeight: "inherit",
    whiteSpace: "nowrap",
    cursor: "pointer",
  },
  ".cm-nimboSelectionAction-btn:hover": {
    backgroundColor: "color-mix(in oklch, var(--nimbo-pop-fg) 14%, transparent)",
  },
  ".cm-nimboSelectionAction-btn:focus-visible": {
    outline: "1px solid var(--nimbo-focus)",
    outlineOffset: "-1px",
  },
  ".cm-nimboSelectionAction-icon": {
    flex: "none",
    inlineSize: "0.8125rem",
    blockSize: "0.8125rem",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  ".cm-nimboSelectionAction-btn[data-action='edit'] .cm-nimboSelectionAction-icon": {
    color: "var(--nimbo-agent-pop)",
  },
  ".cm-nimboSelectionAction-kbd": {
    fontFamily: "var(--nimbo-font)",
    fontSize: "0.6875rem",
    fontWeight: "400",
    color: "var(--nimbo-pop-muted)",
    marginInlineStart: "0.125rem",
  },
  ".cm-nimboSelectionAction-sep": {
    inlineSize: "1px",
    blockSize: "0.875rem",
    backgroundColor: "color-mix(in oklch, var(--nimbo-pop-fg) 16%, transparent)",
    flex: "none",
  },
};

/** The frame around the text: transparent on the cell's white, the orange caret, the selection and the active line. */
export const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--nimbo-fg)",
    fontSize: "var(--nimbo-editor-size, var(--nimbo-text-code))",
    "--nimbo-guide-1": "color-mix(in oklch, var(--nimbo-bracket-1) 24%, transparent)",
    "--nimbo-guide-2": "color-mix(in oklch, var(--nimbo-bracket-2) 24%, transparent)",
    "--nimbo-guide-3": "color-mix(in oklch, var(--nimbo-bracket-3) 24%, transparent)",
    "--nimbo-guide-on-1": "var(--nimbo-guide-1)",
    "--nimbo-guide-on-2": "var(--nimbo-guide-2)",
    "--nimbo-guide-on-3": "var(--nimbo-guide-3)",
  },
  "&.cm-focused": {
    outline: "none",
    "--nimbo-guide-on-1": "var(--nimbo-bracket-1)",
    "--nimbo-guide-on-2": "var(--nimbo-bracket-2)",
    "--nimbo-guide-on-3": "var(--nimbo-bracket-3)",
  },
  ".cm-scroller": { fontFamily: "var(--nimbo-mono)", lineHeight: "1.3rem", overflow: "visible" },
  ".cm-content": { padding: "0", caretColor: "var(--nimbo-fill)" },
  ".cm-line": { padding: "0" },
  // line numbers end under the cell number of the header row; the code starts on the cell's text edge
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--nimbo-faint)",
    border: "none",
    fontSize: "0.75rem",
    inlineSize: "var(--nimbo-cell-gutter)",
    marginInlineEnd: "1rem",
  },
  ".cm-lineNumbers": { flex: "1" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0", minInlineSize: "100%" },
  ".cm-activeLineGutter": { backgroundColor: "transparent" },
  // the line the last run failed at: its number in red on a red tint that runs on into the gap before the code
  ".cm-lineNumbers .cm-gutterElement.cm-failedLine": {
    color: "var(--nimbo-err)",
    fontWeight: "500",
    backgroundImage: "linear-gradient(90deg, transparent 1.5rem, var(--nimbo-err-soft) 1.5rem)",
    boxShadow: "0.5rem 0 0 var(--nimbo-err-soft)",
  },
  // the lines an agent changed that no one reviewed: a thin violet bar at the gutter's outer edge, as VS Code marks changed
  // lines, and the number in violet; no tint, so the code reads as code
  ".cm-lineNumbers .cm-gutterElement.cm-agentLine": {
    color: "var(--nimbo-agent)",
    boxShadow: "inset 0.1875rem 0 0 var(--nimbo-agent)",
    cursor: "default",
  },
  // the changes of an agent's edit no one reviewed, in the code (review.ts)
  // over the active line's own band too
  "& .cm-line.cm-reviewAdded, &.cm-focused .cm-line.cm-reviewAdded": {
    backgroundColor: "var(--nimbo-change-added)",
  },
  ".cm-reviewChange": { position: "relative" },
  // room for the buttons, so a long line wraps before them
  ".cm-line.cm-reviewUnder, .cm-reviewRemoved": { paddingInlineEnd: "3.5rem" },
  ".cm-reviewRemoved": {
    display: "block",
    backgroundColor: "var(--nimbo-change-removed)",
    color: "var(--nimbo-fg)",
    textDecoration: "none",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  // over the end of the change's first line, whose code goes on under them
  ".cm-reviewActions": {
    position: "absolute",
    insetBlockStart: "0",
    insetInlineEnd: "0",
    zIndex: "1",
    display: "flex",
    gap: "0.125rem",
  },
  ".cm-reviewActions button": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    blockSize: "1.25rem",
    inlineSize: "1.375rem",
    padding: "0",
    border: "1px solid var(--nimbo-border-2)",
    borderRadius: "var(--nimbo-radius-control)",
    backgroundColor: "var(--nimbo-code)",
    color: "var(--nimbo-fg-2)",
    cursor: "pointer",
  },
  ".cm-reviewActions svg": {
    blockSize: "0.8125rem",
    inlineSize: "0.8125rem",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  ".cm-reviewActions button:hover": { color: "var(--nimbo-fg)", borderColor: "var(--nimbo-agent)" },
  "&.cm-focused .cm-activeLineGutter": {
    backgroundColor: "var(--nimbo-line)",
    color: "var(--nimbo-fg)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderInlineStartColor: "var(--nimbo-fill)",
    borderInlineStartWidth: "2px",
  },
  // the selection tints the selected text alone (marks.ts textSelection), so CodeMirror's own layer, which runs a
  // selected line out to the right edge, stays transparent; a selected line break is a half-character at the line's end
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    { backgroundColor: "transparent" },
  ".cm-textSelection, .cm-lineBreakSelection": { backgroundColor: "var(--nimbo-sel)" },
  ".cm-lineBreakSelection": { inlineSize: "0.5ch" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  // translucent: CodeMirror paints the selection on a layer under the lines, which an opaque active line hid (testing
  // note 6); the editor gets no stacking context of its own, or its tooltips (completions) would fall under the next card
  // --line is translucent in both palettes, and the same band as the active line's gutter
  "&.cm-focused .cm-activeLine": { backgroundColor: "var(--nimbo-line)" },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "var(--nimbo-well)",
    outline: "1px solid var(--nimbo-guide-on)",
  },
  // a find match's text in the ink, as an output's find paints it: the syntax colors fall under 4.5:1 on the amber
  ".cm-searchMatch": { backgroundColor: "var(--nimbo-match)" },
  ".cm-searchMatch, .cm-searchMatch span": { color: "var(--nimbo-fg)" },
  // the other places the selected word appears: the find match's tone, never CodeMirror's own green
  ".cm-selectionMatch": { backgroundColor: "var(--nimbo-match)" },
  // the match the find row stands on: the full amber under dark ink, flat, as in an output's find
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--nimbo-match-current)" },
  ".cm-searchMatch.cm-searchMatch-selected, .cm-searchMatch.cm-searchMatch-selected span": {
    color: "var(--nimbo-match-current-fg)",
  },
  ...bracketRules,
  ...findRowRules,
  ...completionRules,
  ...languageRules,
  ...lineValueRules,
  ...selectionActionRules,
  ".cm-tooltip": {
    backgroundColor: "var(--nimbo-pop)",
    color: "var(--nimbo-pop-fg)",
    border: "none",
    borderRadius: "var(--nimbo-radius-control)",
    boxShadow: "var(--nimbo-shadow-pop)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "color-mix(in oklch, var(--nimbo-pop-fg) 14%, transparent)",
    color: "var(--nimbo-pop-fg)",
  },
  ...hangRules,
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--nimbo-err)",
    textUnderlineOffset: "0.2em",
  },
});
