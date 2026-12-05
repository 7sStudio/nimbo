// git.diff: the two sides of one file, which `staged` and `base` pick, then a
// notebook diff through core's diffNotebooks when both sides parse, else a text diff; binary and oversized sides are
// named, not diffed. An agent's answer leaves the cells' full sources out: the hunks say what changed. The digest of the
// two sides lets a write of one hunk or cell refuse when either changed after the diff was read.
import { createHash } from "node:crypto";
import { join } from "node:path";

import type { z } from "zod";

import type { gitDiff, GitRepo } from "@jsnb/core";
import { InvalidParams } from "@jsnb/core";

import type { Side } from "./content.js";
import { asAdded, blob, isBinary, textOfSide, worktree } from "./content.js";
import type { GitContext } from "./context.js";
import { required, workingSide } from "./context.js";
import { bodyOf, fullOf } from "./bodies.js";
import { checkPath, checkRevision } from "./paths.js";
import type { RepoLocation } from "./status.js";
import { statusOf } from "./status.js";

type DiffInput = z.output<typeof gitDiff.input>;
type DiffOutput = z.input<typeof gitDiff.output>;
export type Sides = {
  /** A staged rename's old path, relative to the workspace. */
  readonly renamedFrom?: string;
  readonly from: string;
  readonly before: Side;
  readonly to: string;
  readonly after: Side;
};

/** The path `at` had in `parent` when `oid` renamed it there (diff-tree -M), else undefined. */
async function renamedAt(
  context: GitContext,
  found: RepoLocation,
  commits: { readonly parent: string; readonly oid: string },
  at: string,
): Promise<string | undefined> {
  const { parent, oid } = commits;
  const args = ["diff-tree", "-r", "-z", "-M", "--name-status", "--no-ext-diff", "--no-textconv"];
  const run = await context.run(found.top, [...args, parent, oid], { read: true });
  const fields = run.stdout.toString("utf8").split("\0");
  for (let index = 0; index < fields.length; index += 1)
    if (fields[index]?.startsWith("R") === true && fields[index + 2] === at)
      return fields[index + 1];
  return undefined;
}

/** A commit's side of a file against its first parent's (none for a root commit). */
async function commitSides(
  context: GitContext,
  found: RepoLocation,
  input: DiffInput,
  at: string,
): Promise<Sides> {
  if (input.base !== undefined || input.staged)
    throw new InvalidParams({
      issues: [{ path: ["commit"], message: "commit cannot go with base or staged" }],
    });
  const oid = await checkRevision(context.root, input.commit ?? "", "commit");
  const parent = await context.run(found.top, ["rev-parse", "--verify", "--quiet", `${oid}^1`], {
    read: true,
    allowFailure: true,
  });
  const short = oid.slice(0, 7);
  const parentOid = parent.code === 0 ? parent.stdout.toString("utf8").trim() : null;
  const after = await blob(found.top, `${oid}:${at}`);
  if (parentOid === null) return { from: "none", before: { kind: "none" }, to: short, after };
  const old = await renamedAt(context, found, { parent: parentOid, oid }, at);
  const renamed =
    old?.startsWith(found.prefix) !== true ? {} : { renamedFrom: old.slice(found.prefix.length) };
  return {
    ...renamed,
    from: `${short}^`,
    before: await blob(found.top, `${parentOid}:${old ?? at}`),
    to: short,
    after,
  };
}

/** HEAD against the index; a staged rename's old side is read at its old path. */
async function stagedSides(found: RepoLocation, repo: GitRepo, path: string): Promise<Sides> {
  const at = `${found.prefix}${path}`;
  const show = (spec: string) => blob(found.top, spec);
  const renamed = repo.staged.find((change) => change.path === path)?.from;
  const old = renamed === undefined || renamed.startsWith("../") ? at : `${found.prefix}${renamed}`;
  return {
    ...(renamed === undefined || renamed.startsWith("../") ? {} : { renamedFrom: renamed }),
    from: "HEAD",
    before: await show(`HEAD:${old}`),
    to: "index",
    after: await show(`:0:${at}`),
  };
}

/** The two sides the input compares: base against the working tree, HEAD against the index, a conflict's HEAD
 * against the working tree, else the index against the working tree; a commit against its parent. A staged rename's
 * old side is its old path. */
async function sidesOf(
  context: GitContext,
  found: RepoLocation,
  input: DiffInput,
  path: string,
): Promise<Sides> {
  const at = `${found.prefix}${path}`;
  const repo = await statusOf(found, context.options);
  const show = (spec: string) => blob(found.top, spec);
  const working = () => workingSide(context, path);
  if (input.commit !== undefined) return commitSides(context, found, input, at);
  if (input.base !== undefined) {
    const oid = await checkRevision(context.root, input.base);
    const before = await show(`${oid}:${at}`);
    const { side } = await asAdded(found.top, at, await working(), await show(`:0:${at}`));
    return { from: input.base, before, to: "worktree", after: side };
  }
  if (input.staged) return stagedSides(found, repo, path);
  const conflicted = repo.conflicts.some((change) => change.path === path);
  if (conflicted) {
    // a conflicted file's side is the file git wrote, markers and all: an open notebook keeps its last parsed state
    const before = await show(`HEAD:${at}`);
    return { from: "HEAD", before, to: "worktree", after: await worktree(context.root, path) };
  }
  return (await changeSides(context, found, path, false)).sides;
}

/**
 * The two sides one change is taken from: the index against the working tree (an open notebook's unsaved state, line
 * ends as git would add them; `converted` when they were changed for that), or with `staged` HEAD against the index.
 */
export async function changeSides(
  context: GitContext,
  found: RepoLocation,
  path: string,
  staged: boolean,
): Promise<{ readonly sides: Sides; readonly converted: boolean; readonly repo: GitRepo }> {
  const repo = await statusOf(found, context.options);
  if (staged) return { sides: await stagedSides(found, repo, path), converted: false, repo };
  const at = `${found.prefix}${path}`;
  const before = await blob(found.top, `:0:${at}`);
  const added = await asAdded(found.top, at, await workingSide(context, path), before);
  const sides = { from: "index", before, to: "worktree", after: added.side };
  return { sides, converted: added.converted, repo };
}

/** What both sides held, as git.diff answers it and a write of one change checks it against. */
export function digestOf(sides: Sides): string {
  const hash = createHash("sha256");
  for (const side of [sides.before, sides.after]) {
    hash.update(side.kind);
    if (side.kind === "bytes") hash.update(`${String(side.bytes.length)}:`).update(side.bytes);
  }
  return hash.update(`${sides.from}\0${sides.to}`).digest("hex").slice(0, 16);
}

/** What the two sides are not diffed for: one too large, or one binary. */
export function undiffable(sides: Sides): "tooLarge" | "binary" | undefined {
  if (sides.before.kind === "tooLarge" || sides.after.kind === "tooLarge") return "tooLarge";
  return isBinary(sides.before) || isBinary(sides.after) ? "binary" : undefined;
}

/** A path git has never seen (not in HEAD, the index or the working tree) is a mistyped one, not an empty diff. */
async function mustBeKnown(found: RepoLocation, path: string): Promise<void> {
  const head = await blob(found.top, `HEAD:${found.prefix}${path}`);
  if (head.kind === "none")
    throw new InvalidParams({
      issues: [
        { path: ["path"], message: `${path}: no such file in HEAD, the index or the working tree` },
      ],
    });
}

/** Whether `at` is a submodule (a gitlink, mode 160000) in HEAD or the index. */
async function isSubmodule(context: GitContext, found: RepoLocation, at: string): Promise<boolean> {
  const read = { read: true, allowFailure: true } as const;
  const [head, index] = await Promise.all([
    context.run(found.top, ["--literal-pathspecs", "ls-tree", "HEAD", "--", at], read),
    context.run(found.top, ["--literal-pathspecs", "ls-files", "--stage", "--", at], read),
  ]);
  return [head, index].some((run) => run.stdout.toString("utf8").startsWith("160000 "));
}

/** The commit `spec` (`HEAD:sub`, `:0:sub`) records, or null. */
async function recorded(context: GitContext, top: string, spec: string): Promise<string | null> {
  const run = await context.run(top, ["rev-parse", "--verify", "--quiet", spec], {
    read: true,
    allowFailure: true,
  });
  return run.code === 0 ? run.stdout.toString("utf8").trim() : null;
}

/** Which commits a submodule's diff compares, as specs; no `toSpec` for the working side (its checkout's HEAD). */
async function submoduleSpecs(context: GitContext, input: DiffInput, at: string) {
  if (input.commit !== undefined) {
    const commit = await checkRevision(context.root, input.commit, "commit");
    const short = commit.slice(0, 7);
    return {
      from: `${short}^`,
      fromSpec: `${commit}^1:${at}`,
      to: short,
      toSpec: `${commit}:${at}`,
    };
  }
  if (input.base !== undefined) {
    const base = await checkRevision(context.root, input.base);
    return { from: input.base, fromSpec: `${base}:${at}`, to: "worktree", toSpec: undefined };
  }
  if (input.staged)
    return { from: "HEAD", fromSpec: `HEAD:${at}`, to: "index", toSpec: `:0:${at}` };
  return { from: "index", fromSpec: `:0:${at}`, to: "worktree", toSpec: undefined };
}

/** A submodule's diff, as git shows it: the commit each side records (the working side is the submodule's HEAD). */
async function submoduleDiff(
  context: GitContext,
  found: RepoLocation,
  input: DiffInput,
  path: string,
): Promise<DiffOutput | undefined> {
  const at = `${found.prefix}${path}`;
  if (!(await isSubmodule(context, found, at))) return undefined;
  const sides = await submoduleSpecs(context, input, at);
  const before = await recorded(context, found.top, sides.fromSpec);
  const after =
    sides.toSpec === undefined
      ? await recorded(context, join(context.root, ...path.split("/")), "HEAD")
      : await recorded(context, found.top, sides.toSpec);
  const { from, to } = sides;
  return { path, from, to, kind: "submodule", submodule: { before, after } };
}

export async function diffFile(context: GitContext, input: DiffInput): Promise<DiffOutput> {
  const found = await required(context);
  const path = await checkPath(context.root, input.path, "path", found.gitDirs);
  const submodule = await submoduleDiff(context, found, input, path);
  if (submodule !== undefined) return submodule;
  const sides = await sidesOf(context, found, input, path);
  if (sides.before.kind === "none" && sides.after.kind === "none") {
    if (input.commit !== undefined)
      throw new InvalidParams({
        issues: [{ path: ["path"], message: `${path}: not in that commit or its parent` }],
      });
    await mustBeKnown(found, path);
  }
  const label = (side: Side, name: string) => (side.kind === "none" ? "none" : name);
  const head = {
    path,
    ...(sides.renamedFrom === undefined ? {} : { renamedFrom: sides.renamedFrom }),
    from: label(sides.before, sides.from),
    to: label(sides.after, sides.to),
  };
  const skipped = undiffable(sides);
  if (skipped !== undefined) return { ...head, kind: skipped };
  const a = textOfSide(sides.before);
  const b = textOfSide(sides.after);
  const digest =
    input.commit === undefined && input.base === undefined ? { digest: digestOf(sides) } : {};
  return { ...head, ...digest, ...bodyOf(input, path, a, b), ...fullOf(input, a, b) };
}
