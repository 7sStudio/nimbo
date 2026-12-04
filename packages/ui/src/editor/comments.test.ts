// Add and Remove Line Comment as VS Code has them, on real views with the cells' grammars: every touched line, every
// range, already commented lines commented again, markdown's block comment where it has no line comment, and a
// markdown cell's JavaScript fence with its own // unless the selection reaches its prose.
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import {
  addLineComment,
  blockCommentToggle,
  editorActions,
  removeLineComment,
} from "./comments.js";
import { grammars } from "./grammars.js";

const viewOf = (
  doc: string,
  ranges: readonly [number, number][],
  grammar: "code" | "markdown" = "code",
) =>
  new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.create(
        ranges.map(([from, to]) => EditorSelection.range(from, to)),
      ),
      extensions: [grammars[grammar], EditorState.allowMultipleSelections.of(true)],
    }),
  });

describe("add line comment", () => {
  it("comments the caret's line, then comments it again", () => {
    const view = viewOf("  let a = 1;\nlet b;", [[4, 4]]);
    expect(addLineComment(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("  // let a = 1;\nlet b;");
    addLineComment(view);
    expect(view.state.doc.toString()).toBe("  // // let a = 1;\nlet b;");
  });

  it("comments every line a selection touches at their least indent, skips blank ones and a last line it only reaches", () => {
    const doc = "if (x) {\n  y();\n\n}\nz();";
    const view = viewOf(doc, [[2, doc.indexOf("z")]]);
    addLineComment(view);
    expect(view.state.doc.toString()).toBe("// if (x) {\n//   y();\n\n// }\nz();");
  });

  it("comments each range of a multiple selection", () => {
    const view = viewOf("a;\nb;\nc;", [
      [0, 0],
      [6, 6],
    ]);
    addLineComment(view);
    expect(view.state.doc.toString()).toBe("// a;\nb;\n// c;");
  });

  it("wraps markdown lines in a block comment", () => {
    const view = viewOf("# Title\ntext", [[0, 9]], "markdown");
    addLineComment(view);
    expect(view.state.doc.toString()).toBe("<!-- # Title\ntext -->");
  });
});

describe("toggle block comment", () => {
  it("puts an empty comment at the caret with the caret inside, and takes it off again", () => {
    const view = viewOf("a;", [[2, 2]]);
    expect(blockCommentToggle(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("a;/*  */");
    expect(view.state.selection.main.head).toBe(5);
    blockCommentToggle(view);
    expect(view.state.doc.toString()).toBe("a;");
  });
});

describe("remove line comment", () => {
  it("takes the line comments off where there are some, and leaves the other lines", () => {
    const view = viewOf("// a;\nb;\n  //c;", [[0, 14]]);
    expect(removeLineComment(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("a;\nb;\n  c;");
    expect(removeLineComment(view)).toBe(false);
  });

  it("unwraps a block comment where the lines have no line comment, in code and in markdown", () => {
    const code = viewOf("/* a; */", [[3, 3]]);
    removeLineComment(code);
    expect(code.state.doc.toString()).toBe("a;");
    const markdown = viewOf("<!-- # Title -->", [[6, 6]], "markdown");
    removeLineComment(markdown);
    expect(markdown.state.doc.toString()).toBe("# Title");
  });
});

describe("comments in a markdown cell's fences", () => {
  const doc = "Intro\n```js\nlet a = 1;\nlet b = 2;\n```\nAfter\n```py\nx = 1\n```";
  const at = (text: string) => doc.indexOf(text);
  const markdown = (from: number, to = from) => viewOf(doc, [[from, to]], "markdown");

  it("comments a JavaScript fence's lines with //", () => {
    const view = markdown(at("let a"), at("let b") + 3);
    editorActions.toggleLineComment(view);
    expect(view.state.doc.toString()).toContain("```js\n// let a = 1;\n// let b = 2;\n```");
    editorActions.toggleLineComment(view);
    expect(view.state.doc.toString()).toBe(doc);
    addLineComment(view);
    removeLineComment(view);
    expect(view.state.doc.toString()).toBe(doc);
    const caret = markdown(at("let b"));
    blockCommentToggle(caret);
    expect(caret.state.doc.toString()).toContain("\n/*  */let b = 2;");
  });

  it("wraps a line of another language's fence in <!-- -->, as prose", () => {
    const view = markdown(at("x = 1"));
    addLineComment(view);
    expect(view.state.doc.toString()).toContain("```py\n<!-- x = 1 -->\n```");
    removeLineComment(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("wraps a selection across a fence and its prose in one <!-- --> that each command takes off again", () => {
    for (const [from, to] of [
      [at("let b"), at("After") + 2],
      [at("Intro"), at("let a") + 3],
    ] as const) {
      const view = markdown(from, to);
      addLineComment(view);
      expect(view.state.doc.toString()).not.toContain("//");
      expect(view.state.doc.toString()).toMatch(/<!-- [^]* -->/u);
      expect(removeLineComment(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
      for (const action of ["toggleLineComment", "toggleBlockComment"] as const) {
        editorActions[action](view);
        expect(view.state.doc.toString()).toContain("<!-- ");
        editorActions[action](view);
        expect(view.state.doc.toString()).toBe(doc);
      }
    }
  });
});
