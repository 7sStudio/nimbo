// The built bin as git's notebook text driver: a real repository whose config runs `dist/main.js textconv` on each
// notebook blob, read through git diff and git log -p as a user does; a .jsnb that is not a notebook shows as it is.
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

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

it("shows a notebook's change in git diff and log -p as cells, not JSON", async () => {
  await withWorkspace(async (ws) => {
    git(ws.dir, "init", "-q", "-b", "main");
    const quote = (word: string) => `'${word}'`;
    git(
      ws.dir,
      "config",
      "diff.nimbo.textconv",
      `${quote(process.execPath)} ${quote(bin)} textconv`,
    );
    git(ws.dir, "config", "diff.nimbo.xfuncname", "^# %% .*$");
    await writeFile(ws.path(".gitattributes"), "*.jsnb diff=nimbo\n");
    const first = notebook(
      '"const a = 1;", "const b = 2;", "", "", "", "a + b;"',
      "2026-12-01T10:00:00Z",
    );
    await writeFile(ws.path("n.jsnb"), first);
    await writeFile(ws.path("broken.jsnb"), "{ not json\n");
    git(ws.dir, "add", "-A");
    git(ws.dir, "commit", "-q", "-m", "first");
    const second = notebook(
      '"const a = 1;", "const b = 2;", "", "", "", "a * b;"',
      "2026-12-02T10:00:00Z",
    );
    await writeFile(ws.path("n.jsnb"), second);
    await writeFile(ws.path("broken.jsnb"), "{ still not json\n");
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
  });
});
