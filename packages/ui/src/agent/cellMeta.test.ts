import type { Cell } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import {
  cellDisplayMeta,
  cellFirstLine,
  cellHasError,
  cellLineCount,
  formatSelectionRange,
  selectionKey,
} from "./cellMeta.js";

function makeCell(overrides: Partial<Cell> = {}): Cell {
  return {
    id: "c_0001",
    type: "server",
    source: "const x = 1;",
    index: 0,
    meta: {},
    status: "idle",
    stale: false,
    lastExecution: null,
    ...overrides,
  };
}

describe("formatSelectionRange", () => {
  it("formats a single line as L<n>", () => {
    expect(formatSelectionRange({ startLine: 14, endLine: 14 })).toBe("L14");
  });

  it("formats a multi-line range with an en-dash", () => {
    expect(formatSelectionRange({ startLine: 14, endLine: 28 })).toBe("L14–L28");
  });

  it("normalizes inverted line bounds", () => {
    expect(formatSelectionRange({ startLine: 28, endLine: 14 })).toBe("L14–L28");
  });
});

describe("selectionKey", () => {
  it("uses cell:from:to when character offsets are present", () => {
    expect(selectionKey({ cell: "c_1", from: 0, to: 42, startLine: 1, endLine: 3 })).toBe(
      "c_1:0:42",
    );
  });

  it("falls back to cell:startLine:endLine when offsets are absent or incomplete", () => {
    expect(selectionKey({ cell: "c_1", startLine: 14, endLine: 28 })).toBe("c_1:14:28");
    expect(selectionKey({ cell: "c_1", from: 10, startLine: 2, endLine: 5 })).toBe("c_1:2:5");
  });
});

describe("cellFirstLine", () => {
  it("returns the trimmed first non-empty line", () => {
    expect(cellFirstLine("\n\n  const total = sum(items);\nreturn total;")).toBe(
      "const total = sum(items);",
    );
  });

  it("strips leading markdown heading markers", () => {
    expect(cellFirstLine("\n### Revenue Breakdown\nDetails below")).toBe("Revenue Breakdown");
    expect(cellFirstLine("#   Overview")).toBe("Overview");
  });

  it("preserves non-heading tokens starting with #", () => {
    expect(cellFirstLine("#privateField = 42;")).toBe("#privateField = 42;");
  });

  it("skips bare heading markers and returns empty string for blank source", () => {
    expect(cellFirstLine("##\nActual content")).toBe("Actual content");
    expect(cellFirstLine("   \n\t\n")).toBe("");
  });

  it("caps long lines cleanly with an ellipsis", () => {
    const longLine = "a".repeat(80);
    const capped = cellFirstLine(longLine);
    expect(capped).toHaveLength(60);
    expect(capped.endsWith("…")).toBe(true);
    expect(cellFirstLine("hello world example", 10)).toBe("hello wor…");
  });
});

describe("cellLineCount", () => {
  it("returns 1 for empty and single-line cells and splits on newlines otherwise", () => {
    expect(cellLineCount("")).toBe(1);
    expect(cellLineCount("const a = 1;")).toBe(1);
    expect(cellLineCount("a\nb\nc")).toBe(3);
    expect(cellLineCount("a\nb\n")).toBe(3);
  });
});

describe("cellHasError", () => {
  it("returns true for execution error status or positive diagnostic counts", () => {
    expect(cellHasError(makeCell({ status: "error" }))).toBe(true);
    expect(cellHasError(makeCell({ status: "ok" }), 2)).toBe(true);
    expect(cellHasError(makeCell({ status: "idle" }), 0)).toBe(false);
    expect(cellHasError(makeCell({ status: "ok" }))).toBe(false);
  });
});

describe("cellDisplayMeta", () => {
  it("resolves tag, label, title, type, line count, and error status", () => {
    const cell = makeCell({
      id: "c_prices",
      type: "server",
      source: "export async function fetchPrices() {\n  return [];\n}",
      status: "ok",
    });

    expect(cellDisplayMeta(cell, 2, "fetchPrices", 1)).toEqual({
      id: "c_prices",
      index: 2,
      tag: "@cell-2",
      label: "Cell 2",
      title: "fetchPrices",
      type: "server",
      lines: 3,
      hasError: true,
    });
  });

  it("falls back from resolvedName to meta.title to first line", () => {
    const titled = makeCell({
      id: "c_titled",
      meta: { title: "Load Data" },
      source: "const data = [];",
    });
    expect(cellDisplayMeta(titled, 1).title).toBe("Load Data");
    expect(cellDisplayMeta(titled, 1, "  ").title).toBe("Load Data");

    const markdown = makeCell({
      id: "c_md",
      type: "markdown",
      source: "## Intro\nParagraph text",
    });
    expect(cellDisplayMeta(markdown, 3).title).toBe("Intro");

    const empty = makeCell({ id: "c_empty", source: "" });
    expect(cellDisplayMeta(empty, 4).title).toBe("");
    expect(cellDisplayMeta(empty, 4).lines).toBe(1);
  });
});
