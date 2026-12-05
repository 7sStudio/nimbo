// One hunk or one cell staged, unstaged and discarded against the real git, each result read back from git itself:
// a file with staged and unstaged changes, new and deleted files, a last line with no newline, CRLF files (stored as
// CRLF, and converted by core.autocrlf), a notebook's added, removed, edited and moved cells with their saved runs, an
// open notebook's unsaved edit, and a request whose diff is stale.
import { readFile, rm, writeFile } from "node:fs/promises";

import { parse, randomIds, serialize } from "@jsnb/core";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { expect, it } from "vitest";

import { startDaemon } from "../../fixtures/daemon.js";
import { isolateGit, makeRepo, notebookText, sh } from "../../fixtures/git.js";

isolateGit();

const index = (dir: string, path: string) => sh(dir, "show", `:${path}`);
const lines = (count: number, change: Readonly<Record<number, string>> = {}) =>
  Array.from({ length: count }, (_, at) => change[at + 1] ?? `line ${String(at + 1)}`).join("\n") +
  "\n";

it("stages, unstages and discards one hunk of a file that also has staged changes", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "a.txt": lines(40) });
    await writeFile(ws.path("a.txt"), lines(40, { 2: "two" }));
    sh(ws.dir, "add", "a.txt");
    await writeFile(ws.path("a.txt"), lines(40, { 2: "two", 20: "twenty", 38: "thirty-eight" }));
    const { client } = await startDaemon(ws);
    const diff = await client.git.diff({ path: "a.txt" });
    expect(diff.text?.hunks).toHaveLength(2);
    await client.git.stageChange({ path: "a.txt", hunk: 1, digest: diff.digest ?? "" });
    expect(index(ws.dir, "a.txt")).toBe(lines(40, { 2: "two", 38: "thirty-eight" }));
    expect(await readFile(ws.path("a.txt"), "utf8")).toBe(
      lines(40, { 2: "two", 20: "twenty", 38: "thirty-eight" }),
    );
    const staged = await client.git.diff({ path: "a.txt", staged: true });
    expect(staged.text?.hunks).toHaveLength(2);
    await client.git.unstageChange({ path: "a.txt", hunk: 0, digest: staged.digest ?? "" });
    expect(index(ws.dir, "a.txt")).toBe(lines(40, { 38: "thirty-eight" }));
    const left = await client.git.diff({ path: "a.txt" });
    await client.git.discardChange({
      path: "a.txt",
      lines: { after: { from: 20, to: 20 }, before: { from: 20, to: 20 } },
      digest: left.digest ?? "",
      confirm: true,
    });
    expect(await readFile(ws.path("a.txt"), "utf8")).toBe(
      lines(40, { 2: "two", 38: "thirty-eight" }),
    );
    expect(index(ws.dir, "a.txt")).toBe(lines(40, { 38: "thirty-eight" }));
  });
});

it("refuses a stale digest and changes nothing, and a discard without confirm", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "a.txt": lines(10) });
    await writeFile(ws.path("a.txt"), lines(10, { 5: "five" }));
    const { client } = await startDaemon(ws);
    const diff = await client.git.diff({ path: "a.txt" });
    await writeFile(ws.path("a.txt"), lines(10, { 5: "FIVE" }));
    await expect(
      client.git.stageChange({ path: "a.txt", hunk: 0, digest: diff.digest ?? "" }),
    ).rejects.toMatchObject({ name: "GitFailed", data: { reason: "stale" } });
    expect(index(ws.dir, "a.txt")).toBe(lines(10));
    await expect(client.git.discardChange({ path: "a.txt", hunk: 0 })).rejects.toMatchObject({
      data: { reason: "confirm" },
    });
    await expect(client.git.stageChange({ path: "a.txt", hunk: 3 })).rejects.toMatchObject({
      name: "InvalidParams",
    });
    await expect(client.git.stageChange({ path: "a.txt" })).rejects.toMatchObject({
      name: "InvalidParams",
    });
  });
});

it("stages part of a new file, then unstages it back to untracked; stages a deletion", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "gone.txt": "x\ny\n" });
    await writeFile(ws.path("new.txt"), "one\ntwo\nthree");
    await rm(ws.path("gone.txt"));
    const { client } = await startDaemon(ws);
    await client.git.stageChange({ path: "new.txt", lines: { after: { from: 1, to: 2 } } });
    expect(index(ws.dir, "new.txt")).toBe("one\ntwo\n");
    await client.git.stageChange({ path: "new.txt", hunk: 0 });
    expect(index(ws.dir, "new.txt")).toBe("one\ntwo\nthree");
    await client.git.unstageChange({ path: "new.txt", hunk: 0 });
    expect(sh(ws.dir, "status", "--porcelain", "--", "new.txt")).toBe("?? new.txt\n");
    await client.git.stageChange({ path: "gone.txt", hunk: 0 });
    expect(sh(ws.dir, "status", "--porcelain", "--", "gone.txt")).toBe("D  gone.txt\n");
    await client.git.unstageChange({ path: "gone.txt", hunk: 0 });
    expect(sh(ws.dir, "status", "--porcelain", "--", "gone.txt")).toBe(" D gone.txt\n");
  });
});

it("keeps a missing final newline, CRLF line ends and a quoted name byte for byte", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "n.txt": "a\nb\nc", "w.txt": "a\r\nb\r\nc\r\n", 'q "é".txt': "x\n" });
    await writeFile(ws.path('q "é".txt'), "y\n");
    await writeFile(ws.path("n.txt"), "A\nb\nc\nd");
    await writeFile(ws.path("w.txt"), "a\r\nB\r\nc\r\n");
    const { client } = await startDaemon(ws);
    const diff = await client.git.diff({ path: "n.txt" });
    expect(diff.text?.hunks).toHaveLength(1);
    await client.git.stageChange({
      path: "n.txt",
      lines: { after: { from: 3, to: 4 }, before: { from: 3, to: 3 } },
    });
    expect(index(ws.dir, "n.txt")).toBe("a\nb\nc\nd");
    await client.git.stageChange({ path: "w.txt", hunk: 0 });
    expect(index(ws.dir, "w.txt")).toBe("a\r\nB\r\nc\r\n");
    await client.git.stageChange({ path: 'q "é".txt', hunk: 0 });
    expect(index(ws.dir, 'q "é".txt')).toBe("y\n");
  });
});

it("diffs and stages a file whose CRLF git turns into LF, and refuses a partial discard of it", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "c.txt": lines(20) });
    sh(ws.dir, "config", "core.autocrlf", "true");
    await writeFile(
      ws.path("c.txt"),
      lines(20, { 3: "three", 18: "eighteen" }).replaceAll("\n", "\r\n"),
    );
    const { client } = await startDaemon(ws);
    const diff = await client.git.diff({ path: "c.txt" });
    expect(diff.text).toMatchObject({ added: 2, removed: 2 });
    await client.git.stageChange({ path: "c.txt", hunk: 1, digest: diff.digest ?? "" });
    expect(index(ws.dir, "c.txt")).toBe(lines(20, { 18: "eighteen" }));
    await expect(
      client.git.discardChange({ path: "c.txt", hunk: 0, confirm: true }),
    ).rejects.toMatchObject({ name: "GitFailed" });
  });
});

type Cell = { id: string; type?: string; source: string };

/** The text the app writes for a notebook text. */
function canonical(text: string): string {
  const parsed = parse(text, { ids: randomIds() });
  if (!parsed.ok) throw parsed.error;
  return serialize(parsed.value.doc);
}

const withRuns = (cells: readonly Cell[], runs: Readonly<Record<string, string>> = {}) => {
  const doc = JSON.parse(notebookText(cells)) as Record<string, unknown>;
  const outputs = Object.fromEntries(
    Object.entries(runs).map(([id, text]) => [
      id,
      {
        status: "ok",
        startedAt: "2026-12-01T10:00:00Z",
        outputs: [{ kind: "stream", stream: "stdout", text }],
      },
    ]),
  );
  return canonical(JSON.stringify(Object.keys(runs).length === 0 ? doc : { ...doc, outputs }));
};

/** The cells of a notebook text, as `id:source`, and its saved runs' ids. */
function cellsOf(text: string) {
  const parsed = parse(text, { ids: randomIds() });
  if (!parsed.ok) throw parsed.error;
  return {
    cells: parsed.value.doc.cells.map((cell) => `${cell.id}:${cell.source}`),
    runs: Object.keys(parsed.value.doc.outputs ?? {}),
  };
}

it("stages and unstages one cell's change at a time, each leaving a notebook in the index", async () => {
  await withWorkspace(async (ws) => {
    const a = { id: "c_aaaaaa", source: "const a = 1;" };
    const b = { id: "c_bbbbbb", source: "const b = 1;" };
    const c = { id: "c_cccccc", source: "const c = 1;" };
    const d = { id: "c_dddddd", source: "const d = 1;" };
    const e = { id: "c_eeeeee", source: "const e = 1;" };
    await makeRepo(ws.dir, {
      "n.jsnb": withRuns([a, b, c, d], { c_aaaaaa: "1" }),
      "m.jsnb": withRuns([a, b, c]),
    });
    const edited = [{ ...a, source: "const a = 2;" }, b, e, d];
    await writeFile(ws.path("n.jsnb"), withRuns(edited, { c_aaaaaa: "2", c_eeeeee: "e" }));
    await writeFile(ws.path("m.jsnb"), withRuns([b, c, a]));
    const { client } = await startDaemon(ws);
    const diff = await client.git.diff({ path: "n.jsnb" });
    expect(diff.kind).toBe("notebook");
    const digest = diff.digest ?? "";
    await client.git.stageChange({ path: "n.jsnb", cell: "c_eeeeee", digest });
    expect(cellsOf(index(ws.dir, "n.jsnb"))).toEqual({
      cells: [
        "c_aaaaaa:const a = 1;",
        "c_bbbbbb:const b = 1;",
        "c_eeeeee:const e = 1;",
        "c_cccccc:const c = 1;",
        "c_dddddd:const d = 1;",
      ],
      runs: ["c_aaaaaa", "c_eeeeee"],
    });
    await expect(
      client.git.stageChange({ path: "n.jsnb", cell: "c_cccccc", digest }),
    ).rejects.toMatchObject({ data: { reason: "stale" } });
    await client.git.stageChange({ path: "n.jsnb", cell: "c_cccccc" });
    await client.git.stageChange({ path: "n.jsnb", cell: "c_aaaaaa" });
    expect(index(ws.dir, "n.jsnb")).toBe(await readFile(ws.path("n.jsnb"), "utf8"));
    await client.git.unstageChange({ path: "n.jsnb", cell: "c_cccccc" });
    expect(cellsOf(index(ws.dir, "n.jsnb")).cells).toEqual([
      "c_aaaaaa:const a = 2;",
      "c_bbbbbb:const b = 1;",
      "c_cccccc:const c = 1;",
      "c_eeeeee:const e = 1;",
      "c_dddddd:const d = 1;",
    ]);
    const moved = await client.git.diff({ path: "m.jsnb" });
    expect(moved.notebook?.stats.moved).toBe(1);
    await client.git.stageChange({ path: "m.jsnb", cell: "c_aaaaaa" });
    expect(index(ws.dir, "m.jsnb")).toBe(withRuns([b, c, a]));
    await client.git.unstageChange({ path: "m.jsnb", cell: "c_aaaaaa" });
    expect(sh(ws.dir, "status", "--porcelain", "--", "m.jsnb")).toBe(" M m.jsnb\n");
    expect(index(ws.dir, "m.jsnb")).toBe(withRuns([a, b, c]));
  });
});

it("stages one cell of a new notebook, and stages and discards an open notebook's unsaved cell edits", async () => {
  await withWorkspace(async (ws) => {
    const a = { id: "c_aaaaaa", source: "const a = 1;" };
    const b = { id: "c_bbbbbb", source: "const b = 1;" };
    await makeRepo(ws.dir, { "n.jsnb": notebookText([a, b]) });
    await writeFile(ws.path("new.jsnb"), notebookText([a, b]));
    const daemon = await startDaemon(ws);
    const { client } = daemon;
    await client.git.stageChange({ path: "new.jsnb", cell: "c_bbbbbb" });
    expect(cellsOf(index(ws.dir, "new.jsnb")).cells).toEqual(["c_bbbbbb:const b = 1;"]);
    await client.notebook.open({ path: "n.jsnb" });
    await client.cell.update({ notebook: "n.jsnb", cell: "c_aaaaaa", source: "const a = 2;" });
    await client.cell.update({ notebook: "n.jsnb", cell: "c_bbbbbb", source: "const b = 2;" });
    await client.git.stageChange({ path: "n.jsnb", cell: "c_bbbbbb" });
    expect(cellsOf(index(ws.dir, "n.jsnb")).cells).toEqual([
      "c_aaaaaa:const a = 1;",
      "c_bbbbbb:const b = 2;",
    ]);
    const diff = await client.git.diff({ path: "n.jsnb" });
    expect(diff.notebook?.stats.modified).toBe(1);
    await client.git.discardChange({
      path: "n.jsnb",
      cell: "c_aaaaaa",
      digest: diff.digest ?? "",
      confirm: true,
    });
    const { cell } = await client.cell.get({ notebook: "n.jsnb", cell: "c_aaaaaa" });
    expect(cell.source).toBe("const a = 1;");
    const kept = await client.cell.get({ notebook: "n.jsnb", cell: "c_bbbbbb" });
    expect(kept.cell.source).toBe("const b = 2;");
    expect(cellsOf(await readFile(ws.path("n.jsnb"), "utf8")).cells).toEqual([
      "c_aaaaaa:const a = 1;",
      "c_bbbbbb:const b = 2;",
    ]);
  });
});
