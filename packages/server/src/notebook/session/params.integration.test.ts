// Integration tests for parameterized runs (`notebook.run` / `cell.run` with `params`):
// default frozen `{}`, typed string/number/boolean params across cells, clean replacement on later runs,
// and immutability enforcement inside server cells. Also verifies `sql.load` for .tsv and .ndjson files.
import { mkdir, writeFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";
import { createNotebook, valueOf } from "../../fixtures/notebook.js";

describe("parameterized runs", () => {
  it("exposes a frozen params built-in that defaults to {} and updates cleanly per run", async () => {
    await withDaemon(async (daemon, ws) => {
      const nb = await createNotebook(daemon, "report.nimbo.ts");
      await nb.add(
        [
          "const snapshot = { ...params };",
          "const frozen = Object.isFrozen(params);",
          "let threw = false;",
          "try { (params as Record<string, unknown>).x = 1; } catch { threw = true; }",
          "({ snapshot, frozen, threw })",
        ].join("\n"),
      );
      const secondCell = await nb.add(
        "({ region: params.region ?? null, limit: params.limit ?? null, active: params.active ?? null })",
      );

      // 1. Default run without params -> frozen {}
      const initial = await daemon.client.notebook.run({
        notebook: nb.notebook,
        select: "all",
      });
      expect(initial.executions.map((e) => e.status)).toEqual(["ok", "ok"]);
      expect(valueOf(initial.executions[0])).toEqual({ snapshot: {}, frozen: true, threw: true });
      expect(valueOf(initial.executions[1])).toEqual({ region: null, limit: null, active: null });

      // 2. Parameterized notebook.run -> all cells see typed params
      const parameterized = await daemon.client.notebook.run({
        notebook: nb.notebook,
        select: "all",
        params: { region: "EU", limit: 5, active: true },
      });
      expect(parameterized.executions.map((e) => e.status)).toEqual(["ok", "ok"]);
      expect(valueOf(parameterized.executions[0])).toEqual({
        snapshot: { region: "EU", limit: 5, active: true },
        frozen: true,
        threw: true,
      });
      expect(valueOf(parameterized.executions[1])).toEqual({
        region: "EU",
        limit: 5,
        active: true,
      });

      // 3. Subsequent parameterized run replaces params cleanly without leaking prior keys
      const replaced = await daemon.client.notebook.run({
        notebook: nb.notebook,
        select: "all",
        params: { region: "US" },
      });
      expect(valueOf(replaced.executions[0])).toEqual({
        snapshot: { region: "US" },
        frozen: true,
        threw: true,
      });
      expect(valueOf(replaced.executions[1])).toEqual({
        region: "US",
        limit: null,
        active: null,
      });

      // 4. Single-cell cell.run with params updates params too
      const single = await daemon.client.cell.run({
        notebook: nb.notebook,
        cell: secondCell,
        params: { region: "APAC", limit: 12, active: false },
      });
      expect(single.execution.status).toBe("ok");
      expect(valueOf(single.execution)).toEqual({ region: "APAC", limit: 12, active: false });

      // 5. Verify sql.load handles .tsv and .ndjson files dropped into data/
      await mkdir(ws.path("data"), { recursive: true });
      await writeFile(ws.path("data/items.tsv"), "name\tqty\napple\t3\npear\t7\n");
      await writeFile(ws.path("data/events.ndjson"), '{"k":"a","n":1}\n{"k":"b","n":2}\n');
      const added = await nb.ran(
        [
          'sql.load("items", "data/items.tsv");',
          'sql.load("events", "data/events.ndjson");',
          '({ items: sql`SELECT * FROM "items" ORDER BY qty`, events: sql`SELECT * FROM "events" ORDER BY n` })',
        ].join("\n"),
      );
      expect(added.execution.status).toBe("ok");
      expect(valueOf(added.execution)).toEqual({
        items: [
          { name: "apple", qty: 3 },
          { name: "pear", qty: 7 },
        ],
        events: [
          { k: "a", n: 1 },
          { k: "b", n: 2 },
        ],
      });
    });
  });
});
