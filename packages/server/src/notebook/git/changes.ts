// Stage, unstage or discard one change of a file: a hunk (or the changed lines in two spans) of a text file, or one cell
// of a notebook. The side the change goes onto is rebuilt with that change alone (core's pickText and pickCell), and the
// whole of that side against the rebuilt one is handed to git as a patch: `git apply --cached` for a stage, with
// `--reverse` for an unstage, and `git apply --reverse` on the working tree for a discard. The patch carries every
// line of the side it changes, so git itself refuses it when that side moved on; the diff's digest refuses earlier,
// when either side changed since the diff was read. Staging never writes the working tree.
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";

import type { z } from "zod";

import type { gitStageChange, LinePick, NotebookDocument } from "@jsnb/core";
import { GitFailed, InvalidParams, pickCell, picksAny, pickText, serialize } from "@jsnb/core";

import { documentOf } from "./bodies.js";
import type { Side } from "./content.js";
import type { GitContext } from "./context.js";
import { required, sessionOf } from "./context.js";
import type { Sides } from "./diff.js";
import { changeSides, digestOf, undiffable } from "./diff.js";
import { checkPath } from "./paths.js";
import type { RepoLocation } from "./status.js";
import { refusal } from "./tree.js";

type ChangeInput = z.output<typeof gitStageChange.input>;

type Choice =
  | { readonly kind: "cell"; readonly cell: string }
  | { readonly kind: "lines"; readonly pick: LinePick };

const invalid = (field: string, message: string): InvalidParams =>
  new InvalidParams({ issues: [{ path: [field], message }] });

/** The change the input names: exactly one of hunk, lines and cell. */
function choiceOf(input: ChangeInput): Choice {
  const given = [input.hunk, input.lines, input.cell].filter((each) => each !== undefined);
  if (given.length !== 1)
    throw invalid("hunk", "name the change by exactly one of hunk, lines and cell");
  if (input.cell !== undefined) return { kind: "cell", cell: input.cell };
  if (input.hunk !== undefined) return { kind: "lines", pick: { hunk: input.hunk } };
  const { before, after } = input.lines ?? {};
  return {
    kind: "lines",
    pick: {
      lines: {
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
      },
    },
  };
}

/** The mode git records for `at` in `spec`'s tree (`HEAD`) or in the index, or undefined. */
async function recordedMode(
  context: GitContext,
  found: RepoLocation,
  at: string,
  spec: "HEAD" | "index",
): Promise<string | undefined> {
  const args = spec === "HEAD" ? ["ls-tree", "HEAD", "--", at] : ["ls-files", "--stage", "--", at];
  const run = await context.run(found.top, ["--literal-pathspecs", ...args], {
    read: true,
    allowFailure: true,
  });
  return /^(\d{6}) /u.exec(run.stdout.toString("utf8"))?.[1];
}

/** The mode a new file of the working tree gets: executable or not. */
async function worktreeMode(context: GitContext, path: string): Promise<string> {
  const stats = await lstat(join(context.root, ...path.split("/"))).catch(() => undefined);
  return stats === undefined || (stats.mode & 0o111) === 0 ? "100644" : "100755";
}

/** A path in a patch's header as git quotes one: in double quotes, `"` and `\` escaped, control characters in octal. */
const quoted = (name: string): string =>
  `"${Array.from(name, (char) => {
    const code = char.charCodeAt(0);
    if (char === '"' || char === "\\") return `\\${char}`;
    return code < 0x20 || code === 0x7f ? `\\${code.toString(8).padStart(3, "0")}` : char;
  }).join("")}"`;

/** A text's lines, each with its own line end; the last may have none. */
function linesOf(bytes: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, start)) {
    lines.push(bytes.subarray(start, at + 1));
    start = at + 1;
  }
  if (start < bytes.length) lines.push(bytes.subarray(start));
  return lines;
}

const marked = (sign: string, line: Buffer): Buffer[] =>
  line.at(-1) === 10
    ? [Buffer.from(sign), line]
    : [Buffer.from(sign), line, Buffer.from("\n\\ No newline at end of file\n")];

/** A patch from `from` to `to` (null: no such file) in one hunk that removes every old line and adds every new one, so
 * git applies it only to exactly `from`. */
function patchOf(
  at: string,
  from: Buffer | null,
  to: Buffer | null,
  mode: string | undefined,
): Buffer {
  const a = from === null ? [] : linesOf(from);
  const b = to === null ? [] : linesOf(to);
  const range = (count: number) => `${String(count === 0 ? 0 : 1)},${String(count)}`;
  const head = [
    `diff --git ${quoted(`a/${at}`)} ${quoted(`b/${at}`)}`,
    ...(from === null ? [`new file mode ${mode ?? "100644"}`] : []),
    ...(to === null ? [`deleted file mode ${mode ?? "100644"}`] : []),
    `--- ${from === null ? "/dev/null" : quoted(`a/${at}`)}`,
    `+++ ${to === null ? "/dev/null" : quoted(`b/${at}`)}`,
    `@@ -${range(a.length)} +${range(b.length)} @@`,
  ];
  return Buffer.concat([
    Buffer.from(`${head.join("\n")}\n`),
    ...a.flatMap((line) => marked("-", line)),
    ...b.flatMap((line) => marked("+", line)),
  ]);
}

const bytesOf = (side: Side): Buffer | null => (side.kind === "bytes" ? side.bytes : null);

type Read = {
  readonly found: RepoLocation;
  readonly path: string;
  readonly at: string;
  readonly sides: Sides;
  readonly converted: boolean;
};

/** The two sides the change is taken from, checked: no conflict, a file git can diff by lines, the digest still
 * theirs. */
async function readSides(
  context: GitContext,
  input: ChangeInput,
  staged: boolean,
  command: string,
): Promise<Read> {
  const found = await required(context);
  const path = await checkPath(context.root, input.path, "path", found.gitDirs);
  const at = `${found.prefix}${path}`;
  const whole = (why: string) =>
    refusal(command, undefined, `${path} ${why}: use the whole-file command`);
  const { sides, converted, repo } = await changeSides(context, found, path, staged);
  if (repo.conflicts.some((change) => change.path === path)) throw whole("has conflicts");
  if (input.digest !== undefined && digestOf(sides) !== input.digest)
    throw refusal(
      command,
      "stale",
      `${path} changed since its diff was read: read the diff again, then pick the change`,
    );
  const skipped = undiffable(sides);
  if (skipped !== undefined) throw whole(skipped === "binary" ? "is binary" : "is over 1 MiB");
  if (sides.before.kind === "none" && sides.after.kind === "none")
    throw invalid("path", `${path}: no change there`);
  const modes = await Promise.all([
    recordedMode(context, found, at, "index"),
    recordedMode(context, found, at, "HEAD"),
  ]);
  const link = await lstat(join(context.root, ...path.split("/"))).catch(() => undefined);
  if (
    modes.some((mode) => mode === "120000" || mode === "160000") ||
    link?.isSymbolicLink() === true
  )
    throw whole("is a symbolic link or a submodule");
  return { found, path, at, sides, converted };
}

const encoded = (text: string | null, latin: boolean): Buffer | null =>
  text === null ? null : Buffer.from(text, latin ? "latin1" : "utf8");

/** The side `onto` names rebuilt with the chosen change alone moved across; null when that leaves no file. */
function rebuilt(read: Read, choice: Choice, onto: "before" | "after"): Buffer | null {
  const { path, sides } = read;
  const other = onto === "before" ? sides.after : sides.before;
  const utf = (side: Side) => (side.kind === "bytes" ? side.bytes.toString("utf8") : null);
  const notebooks = path.endsWith(".jsnb")
    ? [documentOf(utf(sides.before), path, "before"), documentOf(utf(sides.after), path, "after")]
    : [];
  const [left, right] = notebooks;
  if (left !== undefined && right !== undefined) {
    if (choice.kind !== "cell")
      throw invalid("cell", `${path} is a notebook: name the change by its cell`);
    const doc: NotebookDocument | null = pickCell(left, right, choice.cell, onto);
    return doc === null ? null : Buffer.from(serialize(doc));
  }
  if (choice.kind === "cell")
    throw invalid("cell", `${path} is not a readable notebook: name the change by hunk or lines`);
  // latin1 keeps every byte as it is, whatever the file's encoding
  const latin = (side: Side) => (side.kind === "bytes" ? side.bytes.toString("latin1") : null);
  const [a, b] = [latin(sides.before), latin(sides.after)];
  let text: string;
  try {
    if (!picksAny(a, b, choice.pick)) throw invalid("lines", "the lines hold no change");
    text = pickText(a, b, choice.pick, onto);
  } catch (error) {
    if (error instanceof RangeError) throw invalid("hunk", error.message);
    throw error;
  }
  return text === "" && other.kind === "none" ? null : encoded(text, true);
}

const same = (a: Buffer | null, b: Buffer | null): boolean =>
  a === null || b === null ? a === b : a.equals(b);

/** Runs git apply; a patch git refuses means the side changed under it. */
async function apply(
  context: GitContext,
  read: Read,
  args: readonly string[],
  patch: Buffer,
): Promise<void> {
  try {
    await context.run(read.found.top, ["apply", ...args, "--whitespace=nowarn", "-"], {
      input: patch,
    });
  } catch (error) {
    if (!(error instanceof GitFailed) || error.data.reason === "cancelled") throw error;
    throw refusal(
      "apply",
      "stale",
      `${read.path} changed while the change was applied: read the diff again (${error.data.message})`,
    );
  }
}

export async function stageChange(context: GitContext, input: ChangeInput): Promise<void> {
  const read = await readSides(context, input, false, "add");
  const base = bytesOf(read.sides.before);
  const target = rebuilt(read, choiceOf(input), "before");
  if (same(base, target)) throw refusal("add", undefined, `${read.path}: that change is staged`);
  const mode =
    base === null
      ? await worktreeMode(context, read.path)
      : await recordedMode(context, read.found, read.at, "index");
  await apply(context, read, ["--cached"], patchOf(read.at, base, target, mode));
}

export async function unstageChange(context: GitContext, input: ChangeInput): Promise<void> {
  const read = await readSides(context, input, true, "restore");
  const index = bytesOf(read.sides.after);
  const target = rebuilt(read, choiceOf(input), "after");
  if (same(index, target)) throw refusal("restore", undefined, `${read.path}: nothing to unstage`);
  const mode = await recordedMode(context, read.found, read.at, target === null ? "index" : "HEAD");
  await apply(context, read, ["--cached", "--reverse"], patchOf(read.at, target, index, mode));
}

export async function discardChange(
  context: GitContext,
  input: ChangeInput & { readonly confirm: boolean },
): Promise<void> {
  const choice = choiceOf(input);
  const read = await readSides(context, input, false, "restore");
  if (read.converted)
    throw refusal(
      "restore",
      undefined,
      `git converts ${read.path}'s line ends: discard the whole file instead`,
    );
  if (!input.confirm)
    throw refusal(
      "restore",
      "confirm",
      "discarding a change cannot be undone: discard with confirm",
    );
  const working = bytesOf(read.sides.after);
  const target = rebuilt(read, choice, "after");
  if (same(working, target))
    throw refusal("restore", undefined, `${read.path}: nothing to discard`);
  const session = await sessionOf(context, read.path);
  if (target === null) {
    // the file is new: taking its only change back is deleting it
    if (session !== undefined) await context.notebooks.close(read.path);
    await rm(join(context.root, ...read.path.split("/")), { force: true });
    return;
  }
  // what the page shows is on disk before git changes the file under it
  if (session?.context.autosave.state().dirty === true) await session.save(true);
  const mode = await recordedMode(context, read.found, read.at, "index");
  await apply(context, read, ["--reverse"], patchOf(read.at, target, working, mode));
  await session?.mergeDisk();
}
