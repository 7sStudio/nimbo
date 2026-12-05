// git's text driver for notebooks against the real git and the real daemon: kept installed while git.textconv is on,
// in the repository's own config and info/attributes and never in its tree; taken back exactly when it turns off; a
// stale command rewritten at start; nothing done outside a repository or with a command that does not run. The CLI's
// tests run the built nimbo as the command; here a script stands in for it.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import { expect, it } from "vitest";

import { startDaemon } from "../../fixtures/daemon.js";
import { isolateGit, makeRepo, sh } from "../../fixtures/git.js";

isolateGit();

const config = (dir: string) =>
  sh(dir, "config", "--local", "--get-regexp", "^diff\\.").trim().split("\n");

/** A stand-in for the CLI entry: `textconv <file>` prints the file upper-cased; `fails` exits 1. */
async function entryAt(path: string, fails = false): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(
    path,
    fails
      ? "process.exit(1);\n"
      : 'import { readFileSync } from "node:fs";\nprocess.stdout.write(readFileSync(process.argv[3], "utf8").toUpperCase());\n',
  );
  return path;
}

const commandOf = (entry: string) =>
  `sh -c '${process.execPath} ${entry} textconv "$1" 2>/dev/null || cat "$1"' nimbo`;

it("installs the driver when the daemon starts, in the repository's own files only, and removes it when turned off", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "n.jsnb": '{ "a": 1 }\n' });
    const attributes = sh(ws.dir, "rev-parse", "--absolute-git-dir").trim() + "/info/attributes";
    await mkdir(join(attributes, ".."), { recursive: true });
    await writeFile(attributes, "*.png binary\n");
    const entry = await entryAt(ws.path(".tools/nimbo.mjs"));
    const { client } = await startDaemon(ws, { cliEntry: entry });
    expect(await client.git.textconvStatus({})).toEqual({
      installed: true,
      command: commandOf(entry),
      attributes: true,
      attributesFile: attributes,
    });
    expect(config(ws.dir)).toEqual([
      `diff.nimbo.textconv ${commandOf(entry)}`,
      "diff.nimbo.xfuncname ^# %% .*$",
    ]);
    expect(await readFile(attributes, "utf8")).toBe("*.png binary\n*.jsnb diff=nimbo\n");
    expect(sh(ws.dir, "status", "--porcelain", "--", ".gitattributes", "n.jsnb")).toBe("");

    await writeFile(ws.path("n.jsnb"), '{ "a": 2 }\n');
    expect(sh(ws.dir, "diff", "--", "n.jsnb")).toContain('-{ "A": 1 }\n+{ "A": 2 }');

    await client.settings.set({ key: "git.textconv", value: false });
    expect(await client.git.textconvStatus({})).toMatchObject({
      installed: false,
      command: null,
      attributesFile: null,
    });
    expect(sh(ws.dir, "config", "--local", "--list")).not.toContain("diff.nimbo");
    expect(await readFile(attributes, "utf8")).toBe("*.png binary\n");

    await client.settings.set({ key: "git.textconv", value: true });
    expect((await client.git.textconvStatus({})).installed).toBe(true);
    await client.settings.set({ key: "git.enabled", value: false });
    expect((await client.git.textconvStatus({})).installed).toBe(false);
  });
});

it("rewrites a command left by a nimbo that moved, and installs nothing when no command runs", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir, { "n.jsnb": '{ "a": 1 }\n' });
    const old = await entryAt(ws.path(".tools/old/nimbo.mjs"));
    const first = await startDaemon(ws, { cliEntry: old });
    expect((await first.client.git.textconvStatus({})).command).toBe(commandOf(old));
    await first.stop();

    // the nimbo that wrote the command is gone: git still diffs the notebook, as the file itself
    await rm(ws.path(".tools/old"), { recursive: true });
    await writeFile(ws.path("n.jsnb"), '{ "a": 2 }\n');
    expect(sh(ws.dir, "diff", "--", "n.jsnb")).toContain('+{ "a": 2 }');

    const moved = await entryAt(ws.path(".tools/new/nimbo.mjs"));
    const second = await startDaemon(ws, { cliEntry: moved });
    expect((await second.client.git.textconvStatus({})).command).toBe(commandOf(moved));
    await second.client.settings.set({ key: "git.textconv", value: false });
    await second.client.git.textconvStatus({});
    await second.stop();

    const broken = await entryAt(ws.path(".tools/broken/nimbo.mjs"), true);
    const third = await startDaemon(ws, { cliEntry: broken });
    await third.client.settings.set({ key: "git.textconv", value: true });
    expect(await third.client.git.textconvStatus({})).toMatchObject({
      installed: false,
      command: null,
    });
    const info = sh(ws.dir, "rev-parse", "--git-path", "info/attributes").trim();
    await expect(readFile(join(ws.dir, info), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("writes the attributes a linked worktree shares with its main one", async () => {
  await withWorkspace(async (ws) => {
    const main = ws.path("main");
    await mkdir(main);
    await makeRepo(main, { "n.jsnb": "{}\n" });
    const linked = ws.path("linked");
    sh(main, "worktree", "add", "-q", "-b", "side", linked);
    const entry = await entryAt(ws.path(".tools/nimbo.mjs"));
    const { client } = await startDaemon(
      { ...ws, dir: linked, path: (...parts: string[]) => join(linked, ...parts) },
      { cliEntry: entry },
    );
    const state = await client.git.textconvStatus({});
    const common = sh(main, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    expect(state).toMatchObject({
      installed: true,
      attributesFile: join(common, "info/attributes"),
    });
    expect(sh(main, "check-attr", "diff", "--", "n.jsnb").trim()).toBe("n.jsnb: diff: nimbo");
    expect(sh(linked, "status", "--porcelain")).toBe("");
  });
});

it("does nothing in a folder outside any repository", async () => {
  await withWorkspace(async (ws) => {
    const entry = await entryAt(ws.path(".tools/nimbo.mjs"));
    const { client } = await startDaemon(ws, { cliEntry: entry });
    await client.settings.set({ key: "git.textconv", value: false });
    await client.settings.set({ key: "git.textconv", value: true });
    expect((await client.git.status({})).repo).toBeNull();
    await expect(client.git.textconvStatus({})).rejects.toMatchObject({ name: "GitFailed" });
  });
});
