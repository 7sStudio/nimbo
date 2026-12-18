// Real-daemon integration tests for cell.patch (surgical unique-match search/replace,
// provenance/revert, base conflict protection, staleness) and notebook.search (plain text,
// regex, case sensitivity, cell-type filtering, maxMatches/truncated, ReDoS rejection).
import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";

describe("cell.patch", () => {
  it("applies sequential unique edits, preserves $ replacement tokens literally, stamps review provenance, and supports revert", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "patch.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      const ui = daemon.socket({ client: "ui" });
      const agent = daemon.socket({ client: "mcp", agent: "claude-code" });

      const added = await ui.cell.add({
        notebook,
        type: "server",
        source: "const price = 10;\nconst label = 'item';\nprice",
      });
      const got = await agent.cell.get({ notebook, cell: added.cell.id });

      const patched = await agent.cell.patch({
        notebook,
        cell: added.cell.id,
        base: got.textHash,
        edits: [
          { oldText: "const price = 10;", newText: "const price = 25;" },
          { oldText: "const label = 'item';", newText: "const label = '$& $$ $1';" },
          {
            oldText: "const price = 25;\nconst label = '$& $$ $1';",
            newText: "const total = 25;\nconst label = '$& $$ $1';",
          },
        ],
      });

      expect(patched.cell.source).toBe("const total = 25;\nconst label = '$& $$ $1';\nprice");
      expect(patched.textHash).toBeTruthy();
      expect(patched.textHash).not.toBe(got.textHash);
      expect(patched.cell.meta.lastEdit).toMatchObject({
        by: "agent",
        client: "mcp",
        agent: "claude-code",
      });
      expect(patched.cell.meta.lastEdit?.review?.previousSource).toBe(added.cell.source);

      const reverted = await ui.cell.revert({ notebook, cell: added.cell.id });
      expect(reverted.cell.source).toBe(added.cell.source);
    });
  });

  it("replaces all occurrences when replaceAll is true", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "patch-all.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      const { cell } = await daemon.client.cell.add({
        notebook,
        type: "server",
        source: "const foo = 1;\nconst bar = foo + foo;\nbar",
      });
      const patched = await daemon.client.cell.patch({
        notebook,
        cell: cell.id,
        edits: [{ oldText: "foo", newText: "value", replaceAll: true }],
      });
      expect(patched.cell.source).toBe("const value = 1;\nconst bar = value + value;\nbar");
    });
  });

  it("rejects 0 matches or ambiguous matches with InvalidParams and leaves the cell untouched", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "patch-err.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      const original = "const x = 1;\nconst y = x + x;\ny";
      const { cell } = await daemon.client.cell.add({
        notebook,
        type: "server",
        source: original,
      });

      // 0 matches on edit 1 after edit 0 would have matched -> atomic failure, cell untouched
      await expect(
        daemon.client.cell.patch({
          notebook,
          cell: cell.id,
          edits: [
            { oldText: "const x = 1;", newText: "const x = 2;" },
            { oldText: "missingToken", newText: "replacement" },
          ],
        }),
      ).rejects.toMatchObject({
        code: -32602,
        message: expect.stringMatching(/Edit 1.*0 matches/u) as unknown,
      });
      expect((await daemon.client.cell.get({ notebook, cell: cell.id })).cell.source).toBe(
        original,
      );

      // Ambiguous match (3 occurrences of 'x' when replaceAll is false)
      await expect(
        daemon.client.cell.patch({
          notebook,
          cell: cell.id,
          edits: [{ oldText: "x", newText: "z" }],
        }),
      ).rejects.toMatchObject({
        code: -32602,
        message: expect.stringMatching(/Edit 0.*3 matches/u) as unknown,
      });
      expect((await daemon.client.cell.get({ notebook, cell: cell.id })).cell.source).toBe(
        original,
      );
    });
  });

  it("marks dependent cells stale and detects stale base conflicts like cell.update", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "patch-stale.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      const a = await daemon.client.cell.add({
        notebook,
        type: "server",
        source: "const a = 1;",
        run: true,
      });
      const b = await daemon.client.cell.add({
        notebook,
        type: "server",
        source: "a + 1",
        run: true,
      });

      const before = await daemon.client.cell.get({ notebook, cell: a.cell.id });
      const first = await daemon.client.cell.patch({
        notebook,
        cell: a.cell.id,
        base: before.textHash,
        edits: [{ oldText: "1", newText: "2" }],
      });
      expect(first.cell.source).toBe("const a = 2;");

      const graph = await daemon.client.notebook.graph({ notebook });
      const dep = graph.cells.find((c) => c.id === b.cell.id);
      expect(dep?.stale).toBe(true);

      // Sending the stale base hash triggers a conflict on the notebook session
      await daemon.socket({ client: "mcp", agent: "other" }).cell.patch({
        notebook,
        cell: a.cell.id,
        base: before.textHash,
        edits: [{ oldText: "2", newText: "3" }],
      });
      const state = await daemon.client.notebook.get({ notebook });
      expect(state.notebook.conflict?.cells).toContain(a.cell.id);
    });
  });
});

describe("notebook.search", () => {
  it("searches plain text and regex across cell types, returns textHash usable with cell.patch, and respects maxMatches/truncated", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "search.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      const md = await daemon.client.cell.add({
        notebook,
        type: "markdown",
        source: "# Sales Report\nRevenue summary",
      });
      const srv = await daemon.client.cell.add({
        notebook,
        type: "server",
        source: "const revenue = 100;\nconst RevenueTotal = revenue * 2;\nRevenueTotal",
      });
      await daemon.client.cell.update({
        notebook,
        cell: srv.cell.id,
        meta: { title: "Compute revenue" },
      });
      const cli = await daemon.client.cell.add({
        notebook,
        type: "client",
        source: "display.div('Revenue: ' + 200);",
      });

      // Default case-insensitive plain-text search
      const plain = await daemon.client.notebook.search({ notebook, query: "revenue" });
      expect(plain.truncated).toBe(false);
      expect(plain.matches).toEqual([
        {
          cell: md.cell.id,
          type: "markdown",
          line: 2,
          text: "Revenue summary",
          textHash: expect.any(String) as unknown,
        },
        {
          cell: srv.cell.id,
          type: "server",
          title: "Compute revenue",
          line: 1,
          text: "const revenue = 100;",
          textHash: expect.any(String) as unknown,
        },
        {
          cell: srv.cell.id,
          type: "server",
          title: "Compute revenue",
          line: 2,
          text: "const RevenueTotal = revenue * 2;",
          textHash: expect.any(String) as unknown,
        },
        {
          cell: srv.cell.id,
          type: "server",
          title: "Compute revenue",
          line: 3,
          text: "RevenueTotal",
          textHash: expect.any(String) as unknown,
        },
        {
          cell: cli.cell.id,
          type: "client",
          line: 1,
          text: "display.div('Revenue: ' + 200);",
          textHash: expect.any(String) as unknown,
        },
      ]);

      // Chain textHash from notebook.search straight into cell.patch
      const srvMatch = plain.matches.find((m) => m.cell === srv.cell.id);
      const patched = await daemon.client.cell.patch({
        notebook,
        cell: srv.cell.id,
        base: srvMatch?.textHash,
        edits: [{ oldText: "100", newText: "150" }],
      });
      expect(patched.cell.source).toContain("const revenue = 150;");

      // Case-sensitive + cell-type filter
      const sensitive = await daemon.client.notebook.search({
        notebook,
        query: "RevenueTotal",
        caseSensitive: true,
        types: ["server"],
      });
      expect(sensitive.matches).toHaveLength(2);
      expect(sensitive.matches.every((m) => m.cell === srv.cell.id)).toBe(true);

      // Regex search
      const re = await daemon.client.notebook.search({
        notebook,
        query: String.raw`=\s*\d+;`,
        regex: true,
      });
      expect(re.matches).toHaveLength(1);
      expect(re.matches[0]?.text).toBe("const revenue = 150;");

      // Exact maxMatches boundary (truncated: false when total === maxMatches, true when more exist)
      const exact = await daemon.client.notebook.search({
        notebook,
        query: "revenue",
        maxMatches: 5,
      });
      expect(exact.matches).toHaveLength(5);
      expect(exact.truncated).toBe(false);

      const capped = await daemon.client.notebook.search({
        notebook,
        query: "revenue",
        maxMatches: 2,
      });
      expect(capped.matches).toHaveLength(2);
      expect(capped.truncated).toBe(true);
    });
  });

  it("rejects invalid regexes and nested-quantifier ReDoS patterns with InvalidParams", async () => {
    await withDaemon(async (daemon) => {
      const notebook = "search-bad.nimbo.ts";
      await daemon.client.notebook.create({ path: notebook });
      await daemon.client.cell.add({
        notebook,
        type: "server",
        source: "aaaaaaaaaaaaaaaaaaaaaaaa!",
      });

      await expect(
        daemon.client.notebook.search({
          notebook,
          query: "[unclosed",
          regex: true,
        }),
      ).rejects.toMatchObject({ code: -32602 });

      await expect(
        daemon.client.notebook.search({
          notebook,
          query: "(a+)+$",
          regex: true,
        }),
      ).rejects.toMatchObject({ code: -32602 });
    });
  });
});
