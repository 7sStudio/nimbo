// Add and Remove Line Comment as VS Code has them, on real views with the cells' grammars: every touched line, every
// range, already commented lines commented again, and markdown's block comment where it has no line comment.
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import { addLineComment, blockCommentToggle, removeLineComment } from "./comments.js";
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
