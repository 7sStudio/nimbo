import { describe, expect, it } from "vitest";

import { CellNotFound } from "../errors/api.js";
import type { DocumentCell, NotebookDocument, SavedRun } from "../format/schema.js";
import { pickCell, pickText, picksAny } from "./partial.js";
import { textDiff } from "./textDiff.js";

const lines = (count: number, change: (at: number) => string | undefined = () => undefined) =>
  Array.from({ length: count }, (_, at) => change(at) ?? `line ${String(at + 1)}`);
const file = (parts: readonly string[]) => `${parts.join("\n")}\n`;

describe("pickText", () => {
  const before = file(lines(30));
  const after = file(lines(30, (at) => (at === 2 ? "two" : at === 25 ? "twenty-five" : undefined)));

  it("applies one hunk of two onto the old side, and takes it back from the new side", () => {
    expect(textDiff(before, after).hunks).toHaveLength(2);
    const first = file(lines(30, (at) => (at === 2 ? "two" : undefined)));
    const second = file(lines(30, (at) => (at === 25 ? "twenty-five" : undefined)));
    expect(pickText(before, after, { hunk: 0 }, "before")).toBe(first);
    expect(pickText(before, after, { hunk: 1 }, "before")).toBe(second);
    expect(pickText(before, after, { hunk: 0 }, "after")).toBe(second);
    expect(pickText(before, after, { hunk: 1 }, "after")).toBe(first);
  });

  it("takes the changed lines inside line spans, a chunk of a diff editor", () => {
    const picked = pickText(before, after, { lines: { before: { from: 3, to: 3 } } }, "before");
    expect(picked).toBe(file(lines(30).filter((_, at) => at !== 2)));
    expect(picksAny(before, after, { lines: { after: { from: 10, to: 12 } } })).toBe(false);
    expect(picksAny(before, after, { lines: { after: { from: 26, to: 26 } } })).toBe(true);
  });

  it("refuses a hunk past the last", () => {
    expect(() => pickText(before, after, { hunk: 2 }, "before")).toThrow(/has 2 hunks/u);
  });

  it("keeps a missing final newline and CR line ends as they are", () => {
    expect(pickText("a\nb", "a\nB", { hunk: 0 }, "before")).toBe("a\nB");
    expect(pickText("a\nb\n", "a\nb", { hunk: 0 }, "before")).toBe("a\nb");
    expect(pickText("a\r\nb\r\n", "a\r\nB\r\n", { hunk: 0 }, "before")).toBe("a\r\nB\r\n");
  });

  it("builds a new file's lines one by one, and empties a deleted one", () => {
    expect(pickText(null, "x\ny\n", { hunk: 0 }, "before")).toBe("x\ny\n");
    expect(pickText(null, "x\ny\n", { lines: { after: { from: 2, to: 2 } } }, "before")).toBe(
      "y\n",
    );
    expect(pickText("x\ny\n", null, { hunk: 0 }, "before")).toBe("");
    expect(pickText("x\ny\n", null, { hunk: 0 }, "after")).toBe("x\ny\n");
    expect(pickText(null, "x\n", { hunk: 0 }, "after")).toBe("");
  });
});

const cell = (id: string, source: string, type: DocumentCell["type"] = "server"): DocumentCell => ({
  id,
  type,
  source,
  meta: {},
  extra: {},
});

const run = (value: string): SavedRun =>
  ({
    status: "ok",
    startedAt: "2026-12-01T10:00:00Z",
    outputs: [{ kind: "text", text: value }],
  }) as unknown as SavedRun;

const notebook = (
  cells: readonly DocumentCell[],
  outputs?: Readonly<Record<string, SavedRun>>,
): NotebookDocument => ({
  version: 1,
  cells,
  ...(outputs === undefined ? {} : { outputs }),
  extra: {},
});

const ids = (doc: NotebookDocument | null) => doc?.cells.map((each) => `${each.id}:${each.source}`);

describe("pickCell", () => {
  const a = cell("c_aaaaaa", "a");
  const b = cell("c_bbbbbb", "b");
  const c = cell("c_cccccc", "c");
  const d = cell("c_dddddd", "d");

  it("applies one modified cell and leaves the others as the old side has them", () => {
    const before = notebook([a, b, c]);
    const after = notebook([{ ...a, source: "A" }, b, { ...c, source: "C" }]);
    expect(ids(pickCell(before, after, a.id, "before"))).toEqual([
      "c_aaaaaa:A",
      "c_bbbbbb:b",
      "c_cccccc:c",
    ]);
    expect(ids(pickCell(before, after, a.id, "after"))).toEqual([
      "c_aaaaaa:a",
      "c_bbbbbb:b",
      "c_cccccc:C",
    ]);
  });

  it("places an added cell after the cells it follows, skipping other added ones", () => {
    const before = notebook([a, c]);
    const after = notebook([a, d, b, c]);
    expect(ids(pickCell(before, after, b.id, "before"))).toEqual([
      "c_aaaaaa:a",
      "c_bbbbbb:b",
      "c_cccccc:c",
    ]);
    const first = notebook([d, b, a]);
    expect(ids(pickCell(notebook([a]), first, b.id, "before"))).toEqual([
      "c_bbbbbb:b",
      "c_aaaaaa:a",
    ]);
  });

  it("removes a removed cell, and puts it back when taken back", () => {
    const before = notebook([a, b, c]);
    const after = notebook([a, c]);
    expect(ids(pickCell(before, after, b.id, "before"))).toEqual(["c_aaaaaa:a", "c_cccccc:c"]);
    expect(ids(pickCell(before, after, b.id, "after"))).toEqual([
      "c_aaaaaa:a",
      "c_bbbbbb:b",
      "c_cccccc:c",
    ]);
  });

  it("moves a moved cell alone", () => {
    const before = notebook([a, b, c, d]);
    const after = notebook([b, c, d, a]);
    expect(ids(pickCell(before, after, a.id, "before"))).toEqual([
      "c_bbbbbb:b",
      "c_cccccc:c",
      "c_dddddd:d",
      "c_aaaaaa:a",
    ]);
    expect(ids(pickCell(before, after, a.id, "after"))).toEqual([
      "c_aaaaaa:a",
      "c_bbbbbb:b",
      "c_cccccc:c",
      "c_dddddd:d",
    ]);
  });

  it("carries the cell's saved run with it and no other", () => {
    const before = notebook([a, b], { [a.id]: run("1") });
    const after = notebook([a, b], { [a.id]: run("2"), [b.id]: run("3") });
    const picked = pickCell(before, after, b.id, "before");
    expect(picked?.outputs).toEqual({ [a.id]: run("1"), [b.id]: run("3") });
    const removed = pickCell(notebook([a], { [a.id]: run("1") }), notebook([]), a.id, "before");
    expect(removed?.outputs).toEqual({});
    expect(
      pickCell(notebook([a]), notebook([{ ...a, source: "A" }]), a.id, "before"),
    ).not.toHaveProperty("outputs");
  });

  it("makes a new notebook of one cell, and no notebook once its last cell goes", () => {
    const after = { ...notebook([a, b]), jsnb: "0.2.0", extra: { x: 1 } };
    expect(pickCell(null, after, b.id, "before")).toEqual({
      version: 1,
      jsnb: "0.2.0",
      cells: [b],
      extra: { x: 1 },
    });
    expect(pickCell(null, notebook([a]), a.id, "after")).toBeNull();
    expect(pickCell(notebook([a]), null, a.id, "before")).toBeNull();
    expect(ids(pickCell(notebook([a, b]), null, a.id, "before"))).toEqual(["c_bbbbbb:b"]);
  });

  it("refuses a cell with no change", () => {
    expect(() => pickCell(notebook([a]), notebook([a]), a.id, "before")).toThrow(CellNotFound);
    expect(() => pickCell(notebook([a]), notebook([a]), "c_zzzzzz", "before")).toThrow(
      CellNotFound,
    );
  });
});
