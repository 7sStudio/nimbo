// The built bin as git's notebook text driver, installed by the daemon it starts: a real repository whose own config
// and info/attributes then run this `dist/main.js textconv` on each notebook blob, read through git diff and git
// log -p as a user does, nothing of it in git status; a .jsnb that is not a notebook shows as it is; git.textconv off
// takes it back.
import { execFile, execFileSync } from "node:child_process";
import { realpath, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { Workspace } from "@jsnb/test-tools/workspace";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { expect, it } from "vitest";

const bin = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env });

/** `node dist/main.js <argv>` in the workspace, its user config inside it; resolves with the exit code. */
const nimbo = (ws: Workspace, ...argv: string[]): Promise<number> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [bin, ...argv],
      { cwd: ws.dir, env: { ...env, XDG_CONFIG_HOME: ws.path(".user-config") } },
      (error) => {
        resolve(typeof error?.code === "number" ? error.code : 0);
      },
    );
  });

const driver = (dir: string): string => {
  try {
    return git(dir, "config", "--local", "--get", "diff.nimbo.textconv").trim();
  } catch {
    return "";
  }
};

const notebook = (source: string, run: string) => `{
  "version": 1,
  "cells": [
    {
      "id": "c_a1b2c3",
      "type": "server",
      "source": [${source}],
      "meta": {
        "title": "Total",
        "lastEdit": { "by": "user", "client": "ui", "at": "${run}" }
      }
    }
  ],
  "outputs": {
    "c_a1b2c3": {
      "status": "ok",
      "startedAt": "${run}",
      "outputs": [{ "kind": "stream", "stream": "stdout", "text": "${run}\\n" }]
    }
  }
}
`;

it("is installed by the daemon, so git diff and log -p show a notebook's change as cells", async () => {
  await withWorkspace(async (ws) => {
    git(ws.dir, "init", "-q", "-b", "main");
    await writeFile(ws.path(".gitignore"), ".jsnb/\n.user-config/\n");
    const first = notebook(
      '"const a = 1;", "const b = 2;", "", "", "", "a + b;"',
      "2026-12-01T10:00:00Z",
    );
    await writeFile(ws.path("n.jsnb"), first);
    await writeFile(ws.path("broken.jsnb"), "{ not json\n");
    git(ws.dir, "add", "-A");
    git(ws.dir, "commit", "-q", "-m", "first");
    try {
      expect(await nimbo(ws, "config", "set", "editor.fontSize", "15")).toBe(0);
      const quote = (word: string) => (/^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word}'`);
      const real = await realpath(bin);
      await expect.poll(() => driver(ws.dir), { timeout: 10_000, interval: 50 }).not.toBe("");
      expect(
        [bin, real].map(
          (path) =>
            `sh -c '${quote(process.execPath)} ${quote(path)} textconv "$1" 2>/dev/null || cat "$1"' nimbo`,
        ),
      ).toContain(driver(ws.dir));
      expect(git(ws.dir, "status", "--porcelain")).toBe("");

      const second = notebook(
        '"const a = 1;", "const b = 2;", "", "", "", "a * b;"',
        "2026-12-02T10:00:00Z",
      );
      await writeFile(ws.path("n.jsnb"), second);
      await writeFile(ws.path("broken.jsnb"), "{ still not json\n");
      expect(git(ws.dir, "status", "--porcelain")).toBe(" M broken.jsnb\n M n.jsnb\n");
      const diff = git(ws.dir, "diff", "--", "n.jsnb");
      expect(diff).toContain("@@ # %% server c_a1b2c3 · Total");
      expect(diff).toContain("-a + b;\n+a * b;");
      expect(diff).not.toContain("lastEdit");
      expect(diff).not.toContain("2026-12-02");
      expect(git(ws.dir, "diff", "--", "broken.jsnb")).toContain("-{ not json\n+{ still not json");
      git(ws.dir, "commit", "-q", "-am", "second");
      const log = git(ws.dir, "log", "-p", "--format=%s", "--", "n.jsnb");
      expect(log).toContain("+# %% server c_a1b2c3 · Total\n+const a = 1;");
      expect(log).toContain("+# saved run: ok, 1 output");
      expect(git(ws.dir, "show", "HEAD:n.jsnb")).toBe(second);

      expect(await nimbo(ws, "config", "set", "git.textconv", "false")).toBe(0);
      await expect.poll(() => driver(ws.dir), { timeout: 10_000, interval: 50 }).toBe("");
      expect(git(ws.dir, "diff", "HEAD~1", "--", "n.jsnb")).toContain('"a * b;"');
    } finally {
      await nimbo(ws, "stop");
    }
  });
});
