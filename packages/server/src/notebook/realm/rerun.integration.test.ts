// realm.rerunOnReload through real pages: a tab that attaches holding no client run gets the client cells the
// notebook's page ran run again, in the order each first ran, so their containers come back; a cell edited since,
// one that failed and one depending on either are left with their runs; outputs that come out the same leave the
// notebook clean; with the setting off nothing runs again.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RealmPages } from "@jsnb/test-tools/realm";
import { buildRealmPage, startRealmPages, teardownMs } from "@jsnb/test-tools/realm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Daemon } from "../../fixtures/daemon.js";
import { withDaemon } from "../../fixtures/daemon.js";
import type { TestNotebook } from "../../fixtures/notebook.js";
import { createNotebook } from "../../fixtures/notebook.js";

let uiDir: string;
let pages: RealmPages;
beforeAll(async () => {
  uiDir = await mkdtemp(join(tmpdir(), "nimbo-rerun-page-"));
  await buildRealmPage(uiDir);
  pages = await startRealmPages();
});
afterAll(async () => {
  await pages.close();
  await rm(uiDir, { recursive: true, force: true });
}, teardownMs);

async function lastOf(daemon: Daemon, book: TestNotebook, cell: string) {
  const { execution } = await daemon.client.cell.outputs({ notebook: book.notebook, cell });
  return execution;
}

async function ran(daemon: Daemon, book: TestNotebook, cell: string) {
  const { execution } = await daemon.client.cell.run({ notebook: book.notebook, cell });
  return execution;
}

describe("a tab that loads afresh", () => {
  it("runs again the client cells the page ran, in their first order, and leaves the rest", async () => {
    await withDaemon(
      async (daemon) => {
        const { client } = daemon;
        await client.settings.set({ key: "files.autoSave", value: "off" });
        await client.settings.set({ key: "outputs.save", value: "always" });
        const book = await createNotebook(daemon);
        const { notebook } = book;
        const first = await pages.open(daemon, notebook);
        const greet = await book.add('const greeting = "hello"\ndisplay.html(greeting)', "client");
        const again = await book.add('display.html(greeting + " again")', "client");
        const failing = await book.add('display.html("half")\nthrow new Error("no")', "client");
        const edited = await book.add('const n = 1\ndisplay.html("one")', "client");
        const reader = await book.add("display.html(String(n))", "client");
        for (const cell of [greet, again, failing, edited, reader]) await ran(daemon, book, cell);
        await ran(daemon, book, greet); // its first run still comes first
        await client.cell.update({
          notebook,
          cell: edited,
          source: 'const n = 2\ndisplay.html("two")',
        });
        const before = await Promise.all(
          [greet, again, failing, edited, reader].map((cell) => lastOf(daemon, book, cell)),
        );
        expect(before.map((execution) => execution?.status)).toEqual([
          "ok",
          "ok",
          "error",
          "ok",
          "ok",
        ]);
        await client.notebook.save({ notebook });
        await first.close();

        const second = await pages.open(daemon, notebook);
        expect(second.attached).toMatchObject({ ok: true });
        await second.untilText(again, "hello again");
        await second.untilText(greet, "hello");
        const after = await Promise.all(
          [greet, again, failing, edited, reader].map((cell) => lastOf(daemon, book, cell)),
        );
        expect(after[0]?.id).not.toBe(before[0]?.id);
        expect(after[1]?.id).not.toBe(before[1]?.id);
        expect(after[0]?.count ?? 0).toBeLessThan(after[1]?.count ?? 0);
        expect(after.slice(2).map((execution) => execution?.id)).toEqual(
          before.slice(2).map((execution) => execution?.id),
        );
        for (const cell of [failing, edited, reader])
          expect(await second.containerText(cell)).toBeNull();
        expect((await client.notebook.get({ notebook })).notebook.dirty).toBe(false);
        expect(second.errors).toEqual([]);

        await second.close();

        await client.settings.set({ key: "realm.rerunOnReload", value: false });
        const third = await pages.open(daemon, notebook);
        const probe = await book.add("1", "client");
        await ran(daemon, book, probe); // queued behind any run again
        expect((await lastOf(daemon, book, greet))?.id).toBe(after[0]?.id);
        expect(await third.containerText(greet)).toBeNull();
        await third.close();
      },
      { uiDir },
    );
  });
});
