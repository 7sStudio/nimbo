// Local history through a real daemon: what each client's changes leave, looking back, bringing back a notebook, a
// cell, a deleted notebook, and the files and folders that move, go or break meanwhile.
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";

import type { HistoryVersion } from "@jsnb/core";
import {
  historyClear,
  historyDeletedNotebooks,
  historyForgetNotebook,
  historyRestoreNotebook,
} from "@jsnb/core";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import type { Daemon } from "../../fixtures/daemon.js";
import { startDaemon, withDaemon } from "../../fixtures/daemon.js";

const notebook = "a.nimbo.ts";

/** `you` at the page and an agent over MCP. */
const people = (daemon: Daemon) => ({
  you: daemon.socket({ client: "ui" }),
  agent: daemon.socket({ client: "mcp", agent: "claude" }),
});

const listOf = async (daemon: Daemon, input: { cell?: string; query?: string } = {}) =>
  (await daemon.client.history.list({ notebook, ...input })).versions;

/** A version in a line: who, how, and each change as `+name`, `~name`, `-name`. */
const line = (version: HistoryVersion): string => {
  const signs = { added: "+", edited: "~", deleted: "-" } as const;
  const who = version.agent ?? version.by;
  const what = version.changes.map((each) => `${signs[each.change]}${each.name}`);
  return [who, version.kind, ...what, ...(version.moved ? ["moved"] : [])].join(" ");
};
const sources = async (daemon: Daemon, ref = notebook): Promise<string[]> =>
  (await daemon.client.notebook.get({ notebook: ref })).notebook.cells.map((cell) => cell.source);

describe("what each change leaves", () => {
  it("tells who did what: you, an agent, another program; code, titles and order", () =>
    withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const a = (await you.cell.add({ notebook, type: "server", source: "const a = 1;" })).cell.id;
      const b = (await you.cell.add({ notebook, type: "markdown", source: "# Notes" })).cell.id;
      await agent.cell.update({ notebook, cell: a, source: "const a = 1;\nconst a2 = 2;" });
      await you.cell.update({ notebook, cell: a, meta: { title: "Loads" } });
      await agent.cell.move({ notebook, cell: b, after: null });
      await you.cell.update({ notebook, cell: b, meta: { collapsed: true } }); // no change of the notebook
      await daemon.client.notebook.save({ notebook });
      const text = await readFile(ws.path(notebook), "utf8");
      await writeFile(ws.path(notebook), text.replace("# Notes", "# Notes from vim"));
      await daemon.events.until("notebook.reconciled");
      const versions = await listOf(daemon);
      expect(versions.map(line).reverse()).toEqual([
        "user edit +a +Notes",
        "claude edit ~a, a2",
        "user edit ~Loads",
        "claude edit moved",
        "external edit ~Notes from vim",
      ]);
      expect(versions[3]?.changes[0]).toMatchObject({ cell: a, added: 1, removed: 0 });
      expect(versions.map((each) => each.latest)).toEqual([true, false, false, false, false]);
      expect(versions.map((each) => each.previous)).toEqual([
        ...versions.slice(1).map((each) => each.id),
        null,
      ]);
      await daemon.events.until("history.changed", (e) => e.data.latest === versions[0]?.id);
    }));

  it("the page may read it after every change without cutting what is typed into versions", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you } = people(daemon);
      const { cell } = await you.cell.add({ notebook, type: "server", source: "a" });
      for (const source of ["ab", "abc", "abcd"]) {
        await you.cell.update({ notebook, cell: cell.id, source });
        const { versions } = await you.history.list({ notebook });
        expect(versions).toHaveLength(1);
        const { notebook: diff } = await you.history.diff({
          notebook,
          version: versions[0]?.id ?? 0,
          content: true,
        });
        expect(diff.rows[0]?.after?.source).toBe(source);
        await you.history.deletedCells({ notebook });
      }
      // someone who names the version later gets the one they read
      const [read] = await listOf(daemon);
      await you.cell.update({ notebook, cell: cell.id, source: "other" });
      expect(await listOf(daemon)).toHaveLength(2);
      await you.history.restore({ notebook, version: read?.id ?? 0 });
      expect(await sources(daemon)).toEqual(["abcd"]);
    }));

  it("reads one cell's own history, finds deleted code by its text, and pages", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const a = (await you.cell.add({ notebook, type: "server", source: "alpha()" })).cell.id;
      const b = (await agent.cell.add({ notebook, type: "server", source: "BetaThing()" })).cell.id;
      await you.cell.delete({ notebook, cell: b });
      for (const n of [1, 2, 3]) {
        await you.cell.update({ notebook, cell: a, source: `alpha(${String(n)})` });
        await agent.cell.update({ notebook, cell: a, source: `alpha(${String(n)}, "agent")` });
      }
      const all = await listOf(daemon);
      expect((await listOf(daemon, { cell: b })).map(line)).toEqual([
        "user edit ~alpha(1) -BetaThing()",
        "claude edit +BetaThing()",
      ]);
      expect((await listOf(daemon, { query: "betathing" })).map((each) => each.id)).toEqual(
        (await listOf(daemon, { cell: b })).map((each) => each.id),
      );
      expect(await listOf(daemon, { query: "nowhere" })).toEqual([]);
      // b's code, looked for in a's history, is not a's
      expect(await listOf(daemon, { cell: a, query: "betathing" })).toEqual([]);
      const paged: number[] = [];
      let before: number | undefined;
      for (;;) {
        const page = await daemon.client.history.list({
          notebook,
          limit: 2,
          ...(before === undefined ? {} : { before }),
        });
        paged.push(...page.versions.map((each) => each.id));
        before = paged.at(-1);
        if (!page.more) break;
      }
      expect(paged).toEqual(all.map((each) => each.id));
    }));

  it("shows a version against the one before, or against now, whole or for one cell", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const a = (await you.cell.add({ notebook, type: "server", source: "one\ntwo" })).cell.id;
      const b = (await you.cell.add({ notebook, type: "server", source: "other" })).cell.id;
      await agent.cell.update({ notebook, cell: a, source: "one\n2" });
      await you.cell.delete({ notebook, cell: b });
      const [last, edit, first] = await listOf(daemon);
      const diff = (version: number | undefined, more = {}) =>
        daemon.client.history.diff({ notebook, version: version ?? 0, ...more });
      expect((await diff(first?.id)).notebook.stats).toMatchObject({ added: 2, unchanged: 0 });
      expect((await diff(edit?.id)).notebook.stats).toMatchObject({ modified: 1, removed: 0 });
      expect((await diff(edit?.id, { against: "now" })).notebook.stats).toMatchObject({
        modified: 0,
        removed: 1,
      });
      expect((await diff(first?.id, { against: "now" })).notebook.stats).toMatchObject({
        modified: 1,
        removed: 1,
      });
      expect((await diff(last?.id, { against: "now" })).notebook.rows).toEqual([]);
      const one = await diff(first?.id, { against: "now", cell: a, content: true });
      expect(one.notebook.rows.map((row) => [row.before?.source, row.after?.source])).toEqual([
        ["one\ntwo", "one\n2"],
      ]);
      expect(one.notebook.stats).toMatchObject({ modified: 1, removed: 0 });
      await expect(diff(99_999)).rejects.toThrow(/no longer has version 99999/u);
    }));
});

it("says when a cell's code was too large to keep, and only when it changed", () =>
  withDaemon(async (daemon) => {
    await daemon.client.notebook.create({ path: notebook });
    const { you } = people(daemon);
    const big = `// ${"x".repeat(1_100_000)}`;
    const a = (await you.cell.add({ notebook, type: "server", source: big })).cell.id;
    await listOf(daemon);
    await you.cell.add({ notebook, type: "server", source: "other" });
    await listOf(daemon);
    await you.cell.update({ notebook, cell: a, source: `${big}y` });
    const [changed, added] = await listOf(daemon);
    const rowOf = async (version: number | undefined) =>
      (
        await daemon.client.history.diff({ notebook, version: version ?? 0, content: true })
      ).notebook.rows.find((row) => row.after?.id === a);
    expect(await rowOf(changed?.id)).toMatchObject({
      status: "modified",
      before: { large: true, source: "" },
      after: { large: true, source: "" },
      changes: {},
    });
    expect((await rowOf(added?.id))?.status).toBe("unchanged");
  }));

describe("bringing back", () => {
  it("a whole version, exactly, as a version of its own that can be undone", () =>
    withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const add = async (source: string) =>
        (await you.cell.add({ notebook, type: "server", source })).cell.id;
      const [a, b, c, d] = [await add("a"), await add("b"), await add("c"), await add("d")];
      await you.cell.update({ notebook, cell: b, meta: { title: "Bee", manual: true } });
      const good = (await listOf(daemon))[0];
      const file = async () => {
        await daemon.client.notebook.save({ notebook });
        return readFile(ws.path(notebook), "utf8");
      };
      const goodFile = await file();
      await agent.cell.delete({ notebook, cell: b });
      await agent.cell.update({ notebook, cell: a, source: "A", type: "client" });
      await agent.cell.move({ notebook, cell: d, after: null });
      await agent.cell.add({ notebook, type: "markdown", source: "new", after: c });
      const badFile = await file();
      const bad = (await listOf(daemon))[0];
      const done = await you.history.restore({ notebook, version: good?.id ?? 0 });
      expect(await sources(daemon)).toEqual(["a", "b", "c", "d"]);
      expect(await file()).toBe(goodFile);
      expect(done).toMatchObject({ kept: [], masked: [] });
      const [latest] = await listOf(daemon);
      expect(latest).toMatchObject({
        id: done.version,
        kind: "restore",
        from: good?.id,
        by: "user",
        latest: true,
      });
      // nothing to do: no version
      const again = await you.history.restore({ notebook, version: good?.id ?? 0 });
      expect(again).toMatchObject({ changed: [], version: null });
      // and back: the restore is undone as anything else
      await you.history.restore({ notebook, version: bad?.id ?? 0 });
      expect(await file()).toBe(badFile);
    }));

  it("one cell: edited, deleted or added since, the rest left alone", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const add = async (source: string, after?: string | null) =>
        (
          await you.cell.add({
            notebook,
            type: "server",
            source,
            ...(after === undefined ? {} : { after }),
          })
        ).cell.id;
      const [a, b, c] = [await add("a"), await add("b"), await add("c")];
      const version = (await listOf(daemon))[0]?.id ?? 0;
      await agent.cell.update({ notebook, cell: a, source: "A" });
      await agent.cell.update({ notebook, cell: c, source: "C" });
      await agent.cell.delete({ notebook, cell: b });
      const d = await add("d");
      const restore = (cells: string[]) => you.history.restore({ notebook, version, cells });
      expect((await restore([b])).changed).toEqual([b]);
      expect(await sources(daemon)).toEqual(["A", "b", "C", "d"]);
      await restore([a]);
      expect(await sources(daemon)).toEqual(["a", "b", "C", "d"]);
      await restore([d]);
      expect(await sources(daemon)).toEqual(["a", "b", "C"]);
      await expect(restore(["c_zzzzzz"])).rejects.toMatchObject({ code: 1002 });
      expect(await sources(daemon)).toEqual(["a", "b", "C"]);
    }));

  it("a cell that only moved goes back to its place, and no other does", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you } = people(daemon);
      const add = async (source: string) =>
        (await you.cell.add({ notebook, type: "server", source })).cell.id;
      const [a, b] = [await add("a"), await add("b"), await add("c"), await add("d")];
      const version = (await listOf(daemon))[0]?.id ?? 0;
      await you.cell.move({ notebook, cell: a, after: null });
      await you.cell.move({ notebook, cell: a, after: await add("e") });
      await you.cell.update({ notebook, cell: b, source: "B" });
      expect(await sources(daemon)).toEqual(["B", "c", "d", "e", "a"]);
      await you.history.restore({ notebook, version, cells: [b] });
      expect(await sources(daemon)).toEqual(["b", "c", "d", "e", "a"]);
      expect((await you.history.restore({ notebook, version, cells: [a] })).changed).toEqual([a]);
      expect(await sources(daemon)).toEqual(["a", "b", "c", "d", "e"]);
    }));

  it("lists the deleted cells, each with the version that brings it back", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const add = async (source: string) =>
        (await you.cell.add({ notebook, type: "server", source })).cell.id;
      const [a, b, blank] = [await add("const total = 1;"), await add("b"), await add("  ")];
      await you.cell.update({ notebook, cell: b, source: "b, better" });
      await agent.cell.delete({ notebook, cell: a });
      await you.cell.delete({ notebook, cell: b });
      await you.cell.delete({ notebook, cell: blank });
      const deleted = async () => (await daemon.client.history.deletedCells({ notebook })).cells;
      const cells = await deleted();
      expect(cells.map(({ cell, source, by }) => [cell, source, by])).toEqual([
        [b, "b, better", "user"],
        [a, "const total = 1;", "agent"],
      ]);
      expect(cells[1]?.name).toBe("total");
      for (const { cell, version } of cells)
        await you.history.restore({ notebook, version, cells: [cell] });
      expect(await sources(daemon)).toEqual(["const total = 1;", "b, better"]);
      expect(await deleted()).toEqual([]);
    }));

  it("an agent's restore waits for review like its other edits, and runs and outputs stay", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const { cell } = await you.cell.add({
        notebook,
        type: "server",
        source: "40 + 2",
        run: true,
      });
      const version = (await listOf(daemon))[0]?.id ?? 0;
      await you.cell.update({ notebook, cell: cell.id, source: "0" });
      await agent.history.restore({ notebook, version });
      const now = (await daemon.client.cell.get({ notebook, cell: cell.id })).cell;
      expect(now.source).toBe("40 + 2");
      expect(now.lastExecution?.status).toBe("ok");
      expect(now.stale).toBe(false);
      expect(now.meta.lastEdit).toMatchObject({ by: "agent", review: { previousSource: "0" } });
      expect((await listOf(daemon))[0]).toMatchObject({
        kind: "restore",
        by: "agent",
        agent: "claude",
      });
    }));

  it("an undone change reads as an undo", () =>
    withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you, agent } = people(daemon);
      const { cell } = await you.cell.add({ notebook, type: "server", source: "1\n2\n3" });
      await agent.cell.update({ notebook, cell: cell.id, source: "one\n2\nthree" });
      await you.cell.reviewChange({ notebook, cell: cell.id, line: 1, decision: "undo" });
      await agent.cell.update({ notebook, cell: cell.id, source: "x" });
      await you.cell.revert({ notebook, cell: cell.id });
      expect((await listOf(daemon)).map((each) => `${each.by} ${each.kind}`)).toEqual([
        "user undo",
        "agent edit",
        "user undo",
        "agent edit",
        "user edit",
      ]);
    }));
});

describe("secrets", () => {
  const env = { API_TOKEN: "tok-1234567890abcdef" };
  it("are never written, never shown, and still come back while .env holds them", () =>
    withDaemon(
      async (daemon, ws) => {
        await daemon.client.notebook.create({ path: notebook });
        const { you, agent } = people(daemon);
        const code = `call("${env.API_TOKEN}")`;
        const { cell } = await you.cell.add({ notebook, type: "server", source: code });
        const other = (await you.cell.add({ notebook, type: "server", source: `${code} // two` }))
          .cell.id;
        const version = (await listOf(daemon))[0]?.id ?? 0;
        await agent.cell.update({ notebook, cell: cell.id, source: "call()" });
        await you.cell.delete({ notebook, cell: other });
        const shown = JSON.stringify([
          await listOf(daemon),
          await you.history.diff({ notebook, version, content: true }),
          await you.history.diff({ notebook, version, against: "now", content: true }),
          await you.history.deletedCells({ notebook }),
        ]);
        expect(shown).not.toContain(env.API_TOKEN);
        expect(shown).toContain("***");
        await you.history.restore({ notebook, version, cells: [cell.id] });
        expect(await sources(daemon)).toEqual([code]);
        // the secret changed: the old code cannot be whole again
        await agent.cell.update({ notebook, cell: cell.id, source: "call()" });
        await writeFile(ws.path(".env"), "API_TOKEN=another-value-altogether\n");
        await new Promise((done) => setTimeout(done, 300));
        const done = await you.history.restore({ notebook, version });
        expect(done).toMatchObject({ kept: [cell.id], masked: [other] });
        expect(await sources(daemon)).toEqual(["call()", 'call("***") // two']);
        const files = ws.path(".user-config/history");
        for (const file of await readdir(files))
          expect((await readFile(`${files}/${file}`)).includes(env.API_TOKEN)).toBe(false);
      },
      { files: { env } },
    ));
});

describe("over restarts and files that move", () => {
  const restarted = (
    run: (
      ws: Parameters<Parameters<typeof withWorkspace>[0]>[0],
      start: () => Promise<Daemon>,
    ) => Promise<void>,
  ) => withWorkspace((ws) => run(ws, () => startDaemon(ws)));
  const write = async (daemon: Daemon, ref: string, source: string): Promise<string> => {
    await daemon.client.notebook.create({ path: ref });
    const you = daemon.socket({ client: "ui" });
    return (await you.cell.add({ notebook: ref, type: "server", source })).cell.id;
  };
  const lines = async (daemon: Daemon, ref: string) =>
    (await daemon.client.history.list({ notebook: ref })).versions.map(line).reverse();

  it("goes on after a restart, and sees what changed while nimbo was closed", () =>
    restarted(async (ws, start) => {
      const first = await start();
      await write(first, notebook, "const a = 1;");
      await first.stop(); // nothing asked for its history: the stop writes it
      let daemon = await start();
      await daemon.client.notebook.open({ path: notebook });
      expect(await lines(daemon, notebook)).toEqual(["user edit +a"]);
      await daemon.stop();
      const text = await readFile(ws.path(notebook), "utf8");
      await writeFile(ws.path(notebook), text.replace("a = 1", "b = 2"));
      daemon = await start();
      // a closed notebook reads too, and is not opened for it
      expect(await lines(daemon, notebook)).toEqual(["user edit +a"]);
      expect(daemon.events.all().filter((e) => e.type === "notebook.opened")).toEqual([]);
      await daemon.client.notebook.open({ path: notebook });
      expect(await lines(daemon, notebook)).toEqual(["user edit +a", "external edit ~b"]);
    }));

  it("starts with the notebook as it is, for one that has none", () =>
    restarted(async (ws, start) => {
      await writeFile(ws.path(notebook), "// %% server\nconst old = 1;\n");
      const daemon = await start();
      await daemon.client.notebook.open({ path: notebook });
      expect(await lines(daemon, notebook)).toEqual(["external first +old"]);
      const [version] = await listOf(daemon);
      const { notebook: diff } = await daemon.client.history.diff({
        notebook,
        version: version?.id ?? 0,
      });
      expect(diff.stats).toMatchObject({ added: 1 });
      await expect(daemon.client.history.list({ notebook: "no.nimbo.ts" })).rejects.toMatchObject({
        code: 1001,
      });
    }));

  it("follows a rename, open or closed, in nimbo or outside", () =>
    restarted(async (ws, start) => {
      let daemon = await start();
      await write(daemon, notebook, "const a = 1;");
      await daemon.client.notebook.rename({ path: notebook, to: "b.nimbo.ts" });
      expect(await lines(daemon, "b.nimbo.ts")).toEqual(["user edit +a"]);
      await daemon.client.notebook.close({ notebook: "b.nimbo.ts" });
      await daemon.client.notebook.rename({ path: "b.nimbo.ts", to: "sub/c.nimbo.ts" });
      expect(await lines(daemon, "sub/c.nimbo.ts")).toEqual(["user edit +a"]);
      await daemon.stop();
      await rename(ws.path("sub/c.nimbo.ts"), ws.path("d.nimbo.ts"));
      daemon = await start();
      await daemon.client.notebook.open({ path: "d.nimbo.ts" });
      expect(await lines(daemon, "d.nimbo.ts")).toEqual(["user edit +a"]);
      // moved while open, by another program
      await rename(ws.path("d.nimbo.ts"), ws.path("e.nimbo.ts"));
      await daemon.events.until("notebook.moved");
      expect(await lines(daemon, "e.nimbo.ts")).toEqual(["user edit +a"]);
    }));

  it("a copy of a notebook starts its own", () =>
    restarted(async (ws, start) => {
      const daemon = await start();
      await write(daemon, notebook, "const a = 1;");
      await daemon.client.notebook.save({ notebook });
      await writeFile(ws.path("copy.nimbo.ts"), await readFile(ws.path(notebook)));
      await daemon.client.notebook.open({ path: "copy.nimbo.ts" });
      expect(await lines(daemon, "copy.nimbo.ts")).toEqual(["external first +a"]);
      expect(await lines(daemon, notebook)).toEqual(["user edit +a"]);
    }));

  it("brings back deleted notebooks: by nimbo or not, ever opened or not, and never over a file", () =>
    restarted(async (ws, start) => {
      const daemon = await start();
      const call = daemon.client.call;
      const gone = async () => (await call(historyDeletedNotebooks, {})).notebooks;
      await write(daemon, notebook, "const a = 1;");
      await write(daemon, "sub/b.jsnb", "const b = 1;");
      await writeFile(ws.path("never.nimbo.ts"), "// %% server\nconst never = 1;\n");
      expect(await gone()).toEqual([]);
      await daemon.client.notebook.close({ notebook });
      await daemon.client.notebook.close({ notebook: "sub/b.jsnb" });
      const text = await readFile(ws.path(notebook), "utf8");
      await daemon.client.notebook.delete({ path: notebook });
      await daemon.client.notebook.delete({ path: "never.nimbo.ts" });
      await rm(ws.path("sub"), { recursive: true });
      const deleted = await gone();
      expect(deleted.map((each) => each.path).sort()).toEqual([
        notebook,
        "never.nimbo.ts",
        "sub/b.jsnb",
      ]);
      const idOf = (path: string) => deleted.find((each) => each.path === path)?.id ?? 0;
      // another notebook took its place: a new one, with a history of its own
      await write(daemon, notebook, "const other = 1;");
      expect(await lines(daemon, notebook)).toEqual(["user edit +other"]);
      expect(await call(historyRestoreNotebook, { id: idOf(notebook) })).toEqual({
        path: "a-2.nimbo.ts",
        masked: [],
      });
      expect(await readFile(ws.path("a-2.nimbo.ts"), "utf8")).toBe(text);
      await daemon.client.notebook.open({ path: "a-2.nimbo.ts" });
      expect(await lines(daemon, "a-2.nimbo.ts")).toEqual(["user edit +a"]);
      expect(await call(historyRestoreNotebook, { id: idOf("sub/b.jsnb") })).toEqual({
        path: "sub/b.jsnb",
        masked: [],
      });
      await daemon.client.notebook.open({ path: "sub/b.jsnb" });
      expect(await sources(daemon, "sub/b.jsnb")).toEqual(["const b = 1;"]);
      await call(historyForgetNotebook, { id: idOf("never.nimbo.ts") });
      expect(await gone()).toEqual([]);
      await expect(
        call(historyRestoreNotebook, { id: idOf("never.nimbo.ts") }),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(
        call(historyRestoreNotebook, { id: idOf(notebook), to: "../out.nimbo.ts" }),
      ).rejects.toMatchObject({ code: -32602 });
      expect(existsSync(ws.path("../out.nimbo.ts"))).toBe(false);
    }));

  it("a deleted notebook whose file is put back goes on where it was", () =>
    restarted(async (ws, start) => {
      const daemon = await start();
      await write(daemon, notebook, "const a = 1;");
      await daemon.client.notebook.close({ notebook });
      const text = await readFile(ws.path(notebook), "utf8");
      await daemon.client.notebook.delete({ path: notebook });
      await writeFile(ws.path(notebook), text);
      await daemon.client.notebook.open({ path: notebook });
      expect(await lines(daemon, notebook)).toEqual(["user edit +a"]);
      expect((await daemon.client.call(historyDeletedNotebooks, {})).notebooks).toEqual([]);
    }));

  it("clears for good, and starts again from the notebook as it is", () =>
    restarted(async (_ws, start) => {
      const daemon = await start();
      const cell = await write(daemon, notebook, "typed-by-mistake-9000");
      const you = daemon.socket({ client: "ui" });
      await you.cell.update({ notebook, cell, source: "clean" });
      await listOf(daemon);
      await daemon.client.call(historyClear, { notebook });
      expect(await lines(daemon, notebook)).toEqual(["user first +clean"]);
      expect(await listOf(daemon, { query: "mistake" })).toEqual([]);
      await you.cell.update({ notebook, cell, source: "clean 2" });
      expect(await lines(daemon, notebook)).toEqual(["user first +clean", "user edit ~clean 2"]);
    }));
});

it("how long it is kept is the user's alone: no agent and no shared settings file shortens it", () =>
  withDaemon(async (daemon) => {
    const { you, agent } = people(daemon);
    const cli = daemon.http({ client: "cli", agent: "codex" });
    const days = { key: "history.keepDays", value: 1 } as const;
    for (const client of [agent, cli])
      await expect(client.settings.set({ ...days, scope: "user" })).rejects.toThrow(
        /Only the user/u,
      );
    await expect(you.settings.set({ ...days, scope: "workspace" })).rejects.toMatchObject({
      code: -32602,
    });
    await you.settings.set({ ...days, value: 60, scope: "user" });
    expect((await you.settings.get({ key: days.key })).values[days.key]?.value).toBe(60);
  }));

describe("when history cannot be kept", () => {
  it("a notebook that cannot be read is deleted all the same", () =>
    withDaemon(async (daemon, ws) => {
      await mkdir(ws.path("sub"));
      await writeFile(ws.path("sub/locked.nimbo.ts"), "// %% server\n1\n");
      await chmod(ws.path("sub/locked.nimbo.ts"), 0o000);
      await daemon.client.notebook.delete({ path: "sub/locked.nimbo.ts" });
      expect(existsSync(ws.path("sub/locked.nimbo.ts"))).toBe(false);
    }));

  it("notebooks work as ever, and its commands say why", () =>
    withWorkspace(async (ws) => {
      await writeFile(ws.path("blocked"), ""); // a file where the folder would be
      const daemon = await startDaemon(ws, { historyDir: ws.path("blocked/history") });
      await daemon.client.notebook.create({ path: notebook });
      const you = daemon.socket({ client: "ui" });
      const { execution } = await you.cell.add({
        notebook,
        type: "server",
        source: "1 + 1",
        run: true,
      });
      expect(execution?.status).toBe("ok");
      await expect(daemon.client.history.list({ notebook })).rejects.toThrow(
        /Local history cannot be used/u,
      );
      await daemon.client.notebook.close({ notebook });
      await daemon.client.notebook.delete({ path: notebook });
    }));

  it("turned off, nothing is kept; what was kept can still be read", () =>
    withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: notebook });
      const { you } = people(daemon);
      const { cell } = await you.cell.add({ notebook, type: "server", source: "one" });
      expect(await listOf(daemon)).toHaveLength(1);
      await daemon.client.settings.set({ key: "history.enabled", value: false, scope: "user" });
      await you.cell.update({ notebook, cell: cell.id, source: "two" });
      expect((await listOf(daemon)).map(line)).toEqual(["user edit +one"]);
      await daemon.client.settings.set({ key: "history.enabled", value: true, scope: "user" });
      await you.cell.update({ notebook, cell: cell.id, source: "three" });
      expect((await listOf(daemon)).map(line)).toEqual(["user edit ~three", "user edit +one"]);
      await unlink(ws.path(notebook)).catch(() => undefined);
      await mkdir(ws.path("x"));
    }));
});
