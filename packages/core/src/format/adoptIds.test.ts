import { describe, expect, it } from "vitest";

import { adoptIds } from "./adoptIds.js";
import type { DocumentCell } from "./schema.js";

const cell = (id: string, source: string, type: DocumentCell["type"] = "server"): DocumentCell => ({
  id,
  type,
  source,
  meta: {},
  extra: {},
});
const base = [
  cell("c_00000a", "const a = 1;\na"),
  cell("c_00000b", "const b = 2;\nb"),
  cell("c_00000c", "# notes", "markdown"),
];
const read = (...cells: readonly (readonly [string, DocumentCell["type"]?])[]) =>
  cells.map(([source, type], index) => cell(`c_new00${String(index)}`, source, type));
const ids = (cells: readonly DocumentCell[]) =>
  adoptIds(cells, new Set(cells.map((each) => each.id)), base).map((each) => each.id);

describe("adoptIds", () => {
  it("knows an edited cell between the ones that stayed", () => {
    expect(ids(read(["const a = 1;\na"], ["const b = 3;\nb"], ["# notes", "markdown"]))).toEqual([
      "c_00000a",
      "c_00000b",
      "c_00000c",
    ]);
  });

  it("follows cells that moved and leaves a new one its new id", () => {
    expect(
      ids(read(["# notes", "markdown"], ["fetch('/x')"], ["const b = 2;\nb"], ["const a = 1;\na"])),
    ).toEqual(["c_00000c", "c_new001", "c_00000b", "c_00000a"]);
  });

  it("takes a wholly rewritten cell for the only one it can be", () => {
    expect(ids(read(["const a = 1;\na"], ["throw 0"], ["# notes", "markdown"]))).toEqual([
      "c_00000a",
      "c_00000b",
      "c_00000c",
    ]);
  });

  it("tells an edited cell from one added beside it", () => {
    expect(
      ids(read(["const a = 1;\na"], ["let z;"], ["const b = 9;\nb"], ["# notes", "markdown"])),
    ).toEqual(["c_00000a", "c_new001", "c_00000b", "c_00000c"]);
  });

  it("never touches an id the file gave", () => {
    const cells = [cell("c_00000b", "const a = 1;\na"), cell("c_new000", "const b = 2;\nb")];
    expect(adoptIds(cells, new Set(["c_new000"]), base)[0]?.id).toBe("c_00000b");
  });
});
