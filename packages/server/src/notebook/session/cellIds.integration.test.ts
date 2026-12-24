// Every cell has an id, kept for good: a `.nimbo.ts` written by hand gets its ids in the file the first time it is
// opened, and a later edit that drops them changes the cells it changed instead of copying them all.
import { readFile, writeFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";

const ref = "hand.nimbo.ts";
const byHand = [
  "// @ts-nocheck",
  "",
  "// %% [server]",
  "const a = 1;",
  "",
  "// %% [server]",
  "const b = 2;",
  "",
].join("\n");
const withoutIds = (text: string): string => text.replace(/ id=c_\w+/gu, "");

describe("a notebook whose file has no cell ids", () => {
  it("has them in the file once it is opened, and the code above its first cell with them", async () => {
    await withDaemon(async (daemon, ws) => {
      await writeFile(ws.path(ref), byHand);
      const { notebook } = await daemon.client.notebook.open({ path: ref });
      await daemon.events.until("notebook.saved");
      const text = await readFile(ws.path(ref), "utf8");
      expect(notebook.cells.map((cell) => cell.source)).toEqual([
        "// @ts-nocheck",
        "const a = 1;",
        "const b = 2;",
      ]);
      for (const cell of notebook.cells) expect(text).toContain(`// %% [server] id=${cell.id}\n`);
    });
  });

  it("keeps its cells when another program rewrites it without the ids", async () => {
    await withDaemon(async (daemon, ws) => {
      await writeFile(ws.path(ref), byHand);
      const { notebook: opened } = await daemon.client.notebook.open({ path: ref });
      await daemon.events.until("notebook.saved");
      const text = await readFile(ws.path(ref), "utf8");
      await writeFile(ws.path(ref), withoutIds(text).replace("const b = 2;", "const b = 3;"));
      const event = await daemon.events.until("notebook.reconciled");
      const { notebook } = await daemon.client.notebook.get({ notebook: ref });
      expect(notebook.cells.map((cell) => cell.id)).toEqual(opened.cells.map((cell) => cell.id));
      expect(notebook.cells.at(-1)?.source).toBe("const b = 3;");
      expect(event.data).toMatchObject({ changed: [opened.cells[2]?.id], added: [], removed: [] });
      await daemon.client.notebook.save({ notebook: ref });
      expect(await readFile(ws.path(ref), "utf8")).toContain(`id=${opened.cells[2]?.id ?? "?"}\n`);
    });
  });
});
