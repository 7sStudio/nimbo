// cell.outputQuery through the daemon: Filter chips and JSONPath select paths and the nodes
// they name; a wrong query is INVALID_PARAMS on `query`, only a full value is queried.
import type { Daemon } from "../../fixtures/daemon.js";
import { withDaemon } from "../../fixtures/daemon.js";
import { describe, expect, it } from "vitest";

import { createNotebook } from "../../fixtures/notebook.js";

const source = `[
  { id: 1, status: "failed", created: new Date("2026-10-10T14:02:11.000Z"), score: NaN },
  { id: 2, status: "ok", created: new Date("2026-10-11T08:30:00.125Z"), score: 2 },
  { id: 3, status: "failed", created: new Date("2026-10-12T00:00:00.000Z"), score: 3 },
]`;

/** A notebook whose cell ran `source`, and cell.outputQuery on its value. */
async function rowsValue(daemon: Daemon) {
  const book = await createNotebook(daemon);
  const { cell } = await book.ran(source);
  type Mode = "filter" | "jsonpath";
  const query = (mode: Mode, text: unknown, extra: object = {}) =>
    daemon.client.cell.outputQuery({
      notebook: book.notebook,
      cell,
      index: 0,
      mode,
      query: text as string,
      ...extra,
    });
  return { book, cell, query };
}

describe("cell.outputQuery in jsonpath and filter modes", () => {
  it("answers the matching paths, the nodes they name and the count", async () => {
    await withDaemon(async (daemon) => {
      const { query } = await rowsValue(daemon);
      const ids = await query("jsonpath", '$[?@.status == "failed"].id');
      expect(ids).toMatchObject({ mode: "jsonpath", total: 2, truncated: false });
      expect(ids.result).toEqual({ paths: ["$[0]['id']", "$[2]['id']"], value: [1, 3] });
      expect(ids.durationMs).toBeGreaterThanOrEqual(0);
      const one = await query("jsonpath", "$[*].id", { limit: 1 });
      expect(one).toMatchObject({
        result: { paths: ["$[0]['id']"], value: [1] },
        total: 3,
        truncated: true,
      });
      const chips = await query("filter", [{ key: "status", op: "startsWith", value: "fai" }]);
      expect(chips.result.paths).toEqual(["$[0]", "$[2]"]);
      expect(chips.result.value).toMatchObject([{ id: 1 }, { id: 3 }]);
    });
  });
});

describe("cell.outputQuery's refusals", () => {
  it("answers INVALID_PARAMS on `query` for a wrong query or the wrong kind of query", async () => {
    await withDaemon(async (daemon) => {
      const { query } = await rowsValue(daemon);
      const wrong: readonly (readonly [Parameters<typeof query>[0], unknown])[] = [
        ["jsonpath", "$["],
        ["jsonpath", [{ key: "id", op: "exists" }]],
        ["filter", "$[*]"],
        ["filter", [{ key: "id", op: "=" }]],
        ["filter", [{ key: "id", op: "contains", value: 1 }]],
      ];
      for (const [mode, text] of wrong) {
        await expect(query(mode, text)).rejects.toMatchObject({
          code: -32602,
          data: { issues: [{ path: expect.arrayContaining(["query"]) as unknown }] },
        });
      }
    });
  });
});

describe("cell.outputQuery and cell.outputValue without index", () => {
  it("read the last value output of the cell's last run, and say why when there is none", async () => {
    await withDaemon(async (daemon) => {
      const book = await createNotebook(daemon);
      const { cell } = await book.ran('console.log("first"); [{ a: 1 }, { a: 2 }]');
      const at = { notebook: book.notebook, cell };
      const values = await daemon.client.cell.outputQuery({
        ...at,
        mode: "jsonpath",
        query: "$[*].a",
      });
      expect(values.result.value).toEqual([1, 2]);
      expect((await daemon.client.cell.outputValue({ ...at, path: "$[1]" })).json).toEqual({
        a: 2,
      });
      const quiet = await book.ran('console.log("no value"); undefined;');
      await expect(
        daemon.client.cell.outputQuery({ ...at, cell: quiet.cell, mode: "jsonpath", query: "$" }),
      ).rejects.toMatchObject({ name: "InvalidParams", data: { issues: [{ path: ["index"] }] } });
    });
  });
});
