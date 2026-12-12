// Unit and live git-repo integration tests for read-only git.info and git.diff over real daemon RPC.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";
import { isValidGitRef } from "./git.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Nimbo Test",
      GIT_AUTHOR_EMAIL: "test@nimbo.local",
      GIT_COMMITTER_NAME: "Nimbo Test",
      GIT_COMMITTER_EMAIL: "test@nimbo.local",
    },
  });
  return stdout.trim();
}

describe("isValidGitRef", () => {
  it("accepts safe branch names, tags, and commit expressions", () => {
    for (const valid of ["HEAD", "HEAD~1", "main", "feature/git-diff", "v0.5.2", "abc1234"]) {
      expect(isValidGitRef(valid), valid).toBe(true);
    }
  });

  it("rejects empty, flag-like, whitespace, traversal, colon, or control-character refs", () => {
    for (const bad of [
      "",
      "-p",
      "--exec=id",
      "main..HEAD",
      "bad ref",
      "HEAD:file.ts",
      "foo@{1}",
      "a\u0000b",
      "branch.lock",
      "/leading",
      "trailing/",
    ]) {
      expect(isValidGitRef(bad), bad).toBe(false);
    }
  });
});

describe("git.info and git.diff over daemon RPC", () => {
  it("gracefully reports non-git workspaces", async () => {
    await withDaemon(async (daemon) => {
      await daemon.client.notebook.create({ path: "plain.nimbo.ts" });
      await daemon.client.cell.add({
        notebook: "plain.nimbo.ts",
        type: "server",
        source: "const a = 1;",
      });
      const info = await daemon.client.git.info({ notebook: "plain.nimbo.ts" });
      expect(info).toEqual({
        inRepo: false,
        branch: null,
        detached: false,
        dirty: false,
        changedCount: 0,
        notebookStatus: null,
        branches: [],
      });

      const diff = await daemon.client.git.diff({ notebook: "plain.nimbo.ts" });
      expect(diff.existsInRef).toBe(false);
      expect(diff.before).toBe("");
      expect(diff.after).toContain("const a = 1;");
      expect(diff.ref).toBe("HEAD");
    });
  });

  it("reads branches, notebook status, HEAD/branch diffs, untracked files, detached HEAD, and rejects invalid refs", async () => {
    await withDaemon(async (daemon, ws) => {
      await git(ws.dir, ["init", "-b", "main"]);
      await writeFile(ws.path(".gitignore"), ".nimbo/\n.user-config/\n");
      await daemon.client.notebook.create({ path: "demo.nimbo.ts" });
      const added = await daemon.client.cell.add({
        notebook: "demo.nimbo.ts",
        type: "server",
        source: "const version = 'main';",
      });
      await daemon.client.notebook.save({ notebook: "demo.nimbo.ts" });
      await git(ws.dir, ["add", ".gitignore", "demo.nimbo.ts"]);
      await git(ws.dir, ["commit", "-m", "initial notebook"]);

      // Create an alternate branch with different notebook content, then switch back to main.
      await git(ws.dir, ["checkout", "-b", "feature/alt"]);
      await daemon.client.cell.update({
        notebook: "demo.nimbo.ts",
        cell: added.cell.id,
        source: "const version = 'alt';",
      });
      await daemon.client.notebook.save({ notebook: "demo.nimbo.ts" });
      await git(ws.dir, ["add", "demo.nimbo.ts"]);
      await git(ws.dir, ["commit", "-m", "alt branch"]);
      await git(ws.dir, ["checkout", "main"]);
      await daemon.client.notebook.reload({ notebook: "demo.nimbo.ts" });

      // 1. Clean repo on main with both local branches listed (current first).
      const cleanInfo = await daemon.client.git.info({ notebook: "demo.nimbo.ts" });
      expect(cleanInfo).toEqual({
        inRepo: true,
        branch: "main",
        detached: false,
        dirty: false,
        changedCount: 0,
        notebookStatus: "clean",
        branches: ["main", "feature/alt"],
      });

      // 2. Modified notebook in live session + saved on disk.
      await daemon.client.cell.update({
        notebook: "demo.nimbo.ts",
        cell: added.cell.id,
        source: "const version = 'working';",
      });
      await daemon.client.notebook.save({ notebook: "demo.nimbo.ts" });
      const dirtyInfo = await daemon.client.git.info({ notebook: "demo.nimbo.ts" });
      expect(dirtyInfo).toMatchObject({
        inRepo: true,
        branch: "main",
        dirty: true,
        changedCount: 1,
        notebookStatus: "modified",
      });

      const headDiff = await daemon.client.git.diff({ notebook: "demo.nimbo.ts" });
      expect(headDiff.ref).toBe("HEAD");
      expect(headDiff.label).toBe("HEAD");
      expect(headDiff.existsInRef).toBe(true);
      expect(headDiff.before).toContain("const version = 'main';");
      expect(headDiff.after).toContain("const version = 'working';");

      const branchDiff = await daemon.client.git.diff({
        notebook: "demo.nimbo.ts",
        ref: "feature/alt",
      });
      expect(branchDiff.ref).toBe("feature/alt");
      expect(branchDiff.existsInRef).toBe(true);
      expect(branchDiff.before).toContain("const version = 'alt';");
      expect(branchDiff.after).toContain("const version = 'working';");

      // 3. Untracked notebook.
      await daemon.client.notebook.create({ path: "fresh.nimbo.ts" });
      await daemon.client.cell.add({
        notebook: "fresh.nimbo.ts",
        type: "server",
        source: "export const brandNew = 42;",
      });
      await daemon.client.notebook.save({ notebook: "fresh.nimbo.ts" });
      const untrackedInfo = await daemon.client.git.info({ notebook: "fresh.nimbo.ts" });
      expect(untrackedInfo.notebookStatus).toBe("untracked");
      expect(untrackedInfo.changedCount).toBe(2);

      const untrackedDiff = await daemon.client.git.diff({ notebook: "fresh.nimbo.ts" });
      expect(untrackedDiff.existsInRef).toBe(false);
      expect(untrackedDiff.before).toBe("");
      expect(untrackedDiff.after).toContain("brandNew = 42");

      // 4. Invalid ref rejected cleanly.
      await expect(
        daemon.client.git.diff({ notebook: "demo.nimbo.ts", ref: "--exec=bad" }),
      ).rejects.toThrow(/invalid git ref/u);
      await expect(
        daemon.client.git.diff({ notebook: "demo.nimbo.ts", ref: "main..HEAD" }),
      ).rejects.toThrow(/invalid git ref/u);

      // 5. Detached HEAD detected cleanly.
      const sha = await git(ws.dir, ["rev-parse", "--short", "HEAD"]);
      await git(ws.dir, ["checkout", "--detach", "HEAD"]);
      const detachedInfo = await daemon.client.git.info();
      expect(detachedInfo.inRepo).toBe(true);
      expect(detachedInfo.detached).toBe(true);
      expect(detachedInfo.branch).toBe(sha);
      expect(detachedInfo.notebookStatus).toBeNull();
    });
  });
});
