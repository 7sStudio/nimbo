// The last runs of a `.nimbo.ts`, kept beside it: they are there when it opens again, never in the file, gone for a
// cell whose code changed meanwhile, and none are kept when outputs.save is `never`.
import { readFile, writeFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";

const ref = "kept.nimbo.ts";

describe("the outputs of a .nimbo.ts", () => {
  it("come back when it opens again, for the cells whose code is the same", async () => {
    await withDaemon(async ({ client }, ws) => {
      await client.notebook.create({ path: ref });
      const add = (source: string) =>
        client.cell.add({ notebook: ref, type: "server", source, run: true });
      const same = (await add("'kept ' + 'output'")).cell.id;
      const changed = (await add("1 + 1")).cell.id;
      await client.notebook.save({ notebook: ref });
      await client.notebook.close({ notebook: ref });
      const text = await readFile(ws.path(ref), "utf8");
      expect(text).not.toContain("kept output");
      await writeFile(ws.path(ref), text.replace("1 + 1", "1 + 2"));

      await client.notebook.open({ path: ref });
      const { execution } = await client.cell.outputs({ notebook: ref, cell: same });
      expect(execution).toMatchObject({ status: "ok", outputs: [{ kind: "value" }] });
      expect(JSON.stringify(execution)).toContain("kept output");
      expect((await client.cell.outputs({ notebook: ref, cell: changed })).execution).toBeNull();
    });
  });

  it("are not kept when outputs.save is never", async () => {
    await withDaemon(async ({ client }) => {
      await client.settings.set({ key: "outputs.save", value: "never", scope: "workspace" });
      await client.notebook.create({ path: ref });
      const { cell } = await client.cell.add({
        notebook: ref,
        type: "server",
        source: "42",
        run: true,
      });
      await client.notebook.close({ notebook: ref });
      await client.notebook.open({ path: ref });
      expect((await client.cell.outputs({ notebook: ref, cell: cell.id })).execution).toBeNull();
    });
  });
});
