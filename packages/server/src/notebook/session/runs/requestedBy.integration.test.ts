// Who asked for a run (Execution.requestedBy), as the page's Activity log and the cell header say it: the declaration
// of the connection behind cell.add with run, cell.run and notebook.run, kept on the execution cell.outputs answers and
// the cell's summary, saved with the run in the file and back on the restored run after a reopen.
import { readFile } from "node:fs/promises";

import { withDaemon } from "../../../fixtures/daemon.js";
import { describe, expect, it } from "vitest";

const notebook = "a.jsnb";

describe("Execution.requestedBy", () => {
  it("names the connection that asked for each run", async () => {
    await withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const mcp = daemon.socket({ client: "mcp", agent: "claude-code" });
      const added = await mcp.cell.add({ notebook, type: "server", source: "1 + 1", run: true });
      expect(added.execution?.requestedBy).toEqual({ client: "mcp", agent: "claude-code" });
      const ref = { notebook, cell: added.cell.id };
      const ui = await daemon.socket({ client: "ui" }).cell.run(ref);
      expect(ui.execution.requestedBy).toEqual({ client: "ui" });
      const all = await daemon.http({ client: "cli" }).notebook.run({ notebook, select: "all" });
      expect(all.executions.map((run) => run.requestedBy)).toEqual([{ client: "cli" }]);
      const outputs = await daemon.client.cell.outputs(ref);
      expect(outputs.execution?.requestedBy).toEqual({ client: "cli" });
      const { notebook: state } = await daemon.client.notebook.get({ notebook });
      expect(state.cells[0]?.lastExecution?.requestedBy).toEqual({ client: "cli" });
    });
  });

  it("is saved with the run and back after the notebook is reopened", async () => {
    await withDaemon(async (daemon, ws) => {
      const { client } = daemon;
      await client.settings.set({ key: "outputs.save", value: "always" });
      await client.notebook.create({ path: notebook });
      const mcp = daemon.socket({ client: "mcp", agent: "claude-code" });
      const first = await mcp.cell.add({ notebook, type: "server", source: "1 + 1", run: true });
      const cli = daemon.http({ client: "cli" });
      const second = await cli.cell.add({ notebook, type: "server", source: "2 + 2", run: true });
      const page = await daemon.socket({ client: "ui" }).cell.add({
        notebook,
        type: "server",
        source: "3 + 3",
        run: true,
      });
      await client.notebook.save({ notebook });

      const file = JSON.parse(await readFile(ws.path(notebook), "utf8")) as {
        outputs: Record<string, { requestedBy?: unknown }>;
      };
      expect(file.outputs[first.cell.id]?.requestedBy).toEqual({
        client: "mcp",
        agent: "claude-code",
      });
      expect(file.outputs[second.cell.id]?.requestedBy).toEqual({ client: "cli" });
      expect(file.outputs[page.cell.id]?.requestedBy).toEqual({ client: "ui" });

      await client.notebook.close({ notebook });
      const opened = await client.notebook.open({ path: notebook });
      expect(opened.notebook.cells.map((cell) => cell.lastExecution?.requestedBy)).toEqual([
        { client: "mcp", agent: "claude-code" },
        { client: "cli" },
        { client: "ui" },
      ]);
      const restored = await client.cell.outputs({ notebook, cell: first.cell.id });
      expect(restored.execution).toMatchObject({
        restored: true,
        requestedBy: { client: "mcp", agent: "claude-code" },
      });
    });
  });
});
