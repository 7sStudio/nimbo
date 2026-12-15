// Read-only git inspection tests: ambient GIT_* stripping and submodule/nested repo resolution.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { gitInfoOf } from "./git.js";

const exec = promisify(execFile);
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function git(cwd: string, args: readonly string[]): Promise<void> {
  await exec("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

describe("gitInfoOf hardening", () => {
  it("strips ambient GIT_DIR/GIT_WORK_TREE and inspects the workspace repo cleanly", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-git-env-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await git(root, ["init", "-b", "main"]);
    await writeFile(join(root, "a.nimbo.ts"), "// clean\n");
    await git(root, ["add", "a.nimbo.ts"]);
    await git(root, ["commit", "-m", "init"]);

    const prevDir = process.env.GIT_DIR;
    const prevTree = process.env.GIT_WORK_TREE;
    process.env.GIT_DIR = join(root, "nonexistent-git-dir");
    process.env.GIT_WORK_TREE = join(root, "nonexistent-tree");
    try {
      const info = await gitInfoOf(root, "a.nimbo.ts");
      expect(info.inRepo).toBe(true);
      expect(info.branch).toBe("main");
      expect(info.dirty).toBe(false);
      expect(info.notebookStatus).toBe("clean");
    } finally {
      if (prevDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prevDir;
      if (prevTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = prevTree;
    }
  });

  it("resolves --show-toplevel from the notebook's own folder so nested repos / submodules work", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-git-sub-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const sub = join(root, "sub");
    await mkdir(sub, { recursive: true });
    await git(sub, ["init", "-b", "feature"]);
    await writeFile(join(sub, "nested.nimbo.ts"), "// nested\n");
    await git(sub, ["add", "nested.nimbo.ts"]);
    await git(sub, ["commit", "-m", "init nested"]);
    await writeFile(join(sub, "nested.nimbo.ts"), "// modified\n");

    const info = await gitInfoOf(root, "sub/nested.nimbo.ts");
    expect(info.inRepo).toBe(true);
    expect(info.branch).toBe("feature");
    expect(info.dirty).toBe(true);
    expect(info.notebookStatus).toBe("modified");
  });
});
