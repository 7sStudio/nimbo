// Read-only git inspection for git.info and git.diff: strictly execFile("git", ...), 3s timeout, no shell.
import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { GitDiff, GitInfo, GitNotebookStatus } from "@jsnb/core";
import { InvalidParams, NotebookNotFound } from "@jsnb/core";

import { notebookPath } from "../../files/notebooks/notebookFile.js";
import type { Workspace } from "./workspace.js";

const GIT_TIMEOUT_MS = 3_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_BRANCHES = 50;

const NOT_IN_REPO: GitInfo = {
  inRepo: false,
  branch: null,
  detached: false,
  dirty: false,
  changedCount: 0,
  notebookStatus: null,
  branches: [],
};

// eslint-disable-next-line no-control-regex -- intentionally rejecting ASCII control characters in git refs
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/u;
const FORBIDDEN_REF_CHARS = /[\\:*?[\]]/u;

/** Strictly validates a git revision/branch name so it can never be parsed as a flag, range, or pathspec. */
export function isValidGitRef(ref: string): boolean {
  if (ref.length === 0 || ref.length > 200) return false;
  if (ref.startsWith("-") || ref.startsWith("/") || ref.endsWith("/") || ref.endsWith(".")) {
    return false;
  }
  if (CONTROL_OR_SPACE.test(ref) || FORBIDDEN_REF_CHARS.test(ref)) return false;
  if (ref.includes("..") || ref.includes("@{") || ref.includes("//") || ref.endsWith(".lock")) {
    return false;
  }
  return true;
}

type GitExecResult = { readonly ok: true; readonly stdout: string } | { readonly ok: false };

const STRIPPED_GIT_ENV: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]);

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (STRIPPED_GIT_ENV.has(key)) continue;
    env[key] = value;
  }
  return env;
}

function runGit(cwd: string, args: readonly string[]): Promise<GitExecResult> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      ["--no-optional-locks", ...args],
      { cwd, env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: "utf8" },
      (error, stdout) => {
        if (error !== null) {
          resolveRun({ ok: false });
          return;
        }
        resolveRun({ ok: true, stdout });
      },
    );
  });
}

async function existingDir(start: string, fallback: string): Promise<string> {
  let current = start;
  for (;;) {
    const info = await stat(current).catch(() => undefined);
    if (info?.isDirectory() === true) return current;
    const parent = dirname(current);
    if (parent === current) return fallback;
    current = parent;
  }
}

async function gitCwdFor(root: string, notebook?: string): Promise<string> {
  const realRoot = await safeRealpath(root);
  if (notebook === undefined) return realRoot;
  try {
    const abs = await notebookPath(realRoot, notebook);
    return await existingDir(dirname(abs), realRoot);
  } catch {
    return realRoot;
  }
}

async function safeRealpath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return resolve(target);
  }
}

function toPosix(pathText: string): string {
  return sep === "/" ? pathText : pathText.split(sep).join("/");
}

type PorcelainEntry = {
  readonly code: string;
  readonly path: string;
};

function parsePorcelainZ(stdout: string): readonly PorcelainEntry[] {
  const tokens = stdout.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.length < 4) continue;
    const code = token.slice(0, 2);
    const path = token.slice(3);
    entries.push({ code, path });
    // Renames and copies emit a second NUL-terminated original path token.
    if (code.includes("R") || code.includes("C")) i += 1;
  }
  return entries;
}

async function resolveBranch(cwd: string): Promise<{
  readonly branch: string | null;
  readonly detached: boolean;
}> {
  const rev = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (rev.ok) {
    const name = rev.stdout.trim();
    if (name === "HEAD") {
      const sha = await runGit(cwd, ["rev-parse", "--short", "HEAD"]);
      return { branch: sha.ok ? sha.stdout.trim() || "HEAD" : "HEAD", detached: true };
    }
    if (name !== "") return { branch: name, detached: false };
  }
  const unborn = await runGit(cwd, ["symbolic-ref", "--short", "HEAD"]);
  return { branch: unborn.ok ? unborn.stdout.trim() || null : null, detached: false };
}

async function repoRelativePath(
  repoRoot: string,
  workspaceRoot: string,
  notebook: string,
): Promise<string | null> {
  const [realRepo, realWorkspace] = await Promise.all([
    safeRealpath(repoRoot),
    safeRealpath(workspaceRoot),
  ]);
  let absNotebook: string;
  try {
    absNotebook = await notebookPath(realWorkspace, notebook);
  } catch {
    return null;
  }
  const rel = relative(realRepo, absNotebook);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return toPosix(rel);
}

/** Read-only workspace git summary and optional active notebook status (git.info). */
export async function gitInfoOf(root: string, notebook?: string): Promise<GitInfo> {
  const cwd = await gitCwdFor(root, notebook);
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return NOT_IN_REPO;
  const repoRoot = top.stdout.trim();
  if (repoRoot === "") return NOT_IN_REPO;

  const [head, statusRes, refsRes] = await Promise.all([
    resolveBranch(repoRoot),
    runGit(repoRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    runGit(repoRoot, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
  ]);

  const entries = statusRes.ok ? parsePorcelainZ(statusRes.stdout) : [];
  const rawBranches = refsRes.ok
    ? refsRes.stdout
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== "")
    : [];
  const current = head.detached ? null : head.branch;
  const sorted = [...rawBranches].sort((a, b) => {
    if (current !== null) {
      if (a === current) return -1;
      if (b === current) return 1;
    }
    return a.localeCompare(b);
  });
  const branches = sorted.slice(0, MAX_BRANCHES);

  let notebookStatus: GitNotebookStatus | null = null;
  if (notebook !== undefined) {
    const rel = await repoRelativePath(repoRoot, root, notebook);
    if (rel === null) {
      notebookStatus = "outside";
    } else if (statusRes.ok) {
      const match = entries.find((entry) => entry.path === rel);
      notebookStatus =
        match === undefined ? "clean" : match.code === "??" ? "untracked" : "modified";
    } else {
      const single = await runGit(repoRoot, ["status", "--porcelain=v1", "-z", "--", rel]);
      if (single.ok) {
        const match = parsePorcelainZ(single.stdout).find((entry) => entry.path === rel);
        notebookStatus =
          match === undefined ? "clean" : match.code === "??" ? "untracked" : "modified";
      } else {
        notebookStatus = null;
      }
    }
  }

  return {
    inRepo: true,
    branch: head.branch,
    detached: head.detached,
    dirty: statusRes.ok ? entries.length > 0 : true,
    changedCount: entries.length,
    notebookStatus,
    branches,
  };
}

async function currentNotebookText(workspace: Workspace, notebook: string): Promise<string> {
  const open = (await workspace.notebooks.sessions()).find((s) => s.ref === notebook);
  if (open !== undefined) return open.serializedText();
  const abs = await notebookPath(workspace.facts.root, notebook);
  try {
    return await readFile(abs, "utf8");
  } catch {
    throw new NotebookNotFound({ path: notebook });
  }
}

/** Read-only notebook comparison against a git revision (git.diff). */
export async function gitDiffOf(
  workspace: Workspace,
  input: { readonly notebook: string; readonly ref?: string | undefined },
): Promise<GitDiff> {
  const ref = input.ref ?? "HEAD";
  if (!isValidGitRef(ref)) {
    throw new InvalidParams({
      issues: [{ path: ["ref"], message: "invalid git ref" }],
    });
  }
  const after = await currentNotebookText(workspace, input.notebook);
  const cwd = await gitCwdFor(workspace.facts.root, input.notebook);
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { ref, label: ref, before: "", after, existsInRef: false };
  const repoRoot = top.stdout.trim();
  const rel = await repoRelativePath(repoRoot, workspace.facts.root, input.notebook);
  if (rel === null) return { ref, label: ref, before: "", after, existsInRef: false };

  const shown = await runGit(repoRoot, ["show", `${ref}:${rel}`]);
  if (!shown.ok) return { ref, label: ref, before: "", after, existsInRef: false };
  return { ref, label: ref, before: shown.stdout, after, existsInRef: true };
}
