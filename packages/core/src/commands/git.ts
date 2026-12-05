// The Source Control commands: the repository's status, a file's diff (a notebook's
// cell by cell), the whole-file writes (stage, unstage, discard, commit and amend), the same for one hunk or one cell,
// init, and git's text driver for notebooks. Remotes, branches, stash
// and history are in gitRemote.ts, gitBranch.ts, gitStash.ts and gitHistory.ts. A command that can lose work takes
// `confirm`, which the page sets from a dialog and the CLI from --yes.
import { z } from "zod";

import { GitRepo, NotebookDiff, TextDiff } from "../model/gitDiff.js";
import { defineCommand } from "./define.js";

const paths = z.array(z.string().min(1)).min(1).readonly();

/** The explicit yes of a command that can lose work; without it the command refuses (GitFailed, reason confirm). */
export const gitConfirm = z.boolean().default(false);

export const gitStatus = defineCommand({
  name: "git.status",
  description:
    "Show the repository's branch, state and changed files. The git repository the workspace folder is in: the branch, the state (merging, rebasing) and the changed files under the folder as staged, changes (unstaged and untracked) and conflicts, paths relative to the workspace. repo is null when the folder is in no repository or git is not installed. running names the git write under way (from any page, the CLI or an agent), else null.",
  input: z.object({}),
  output: z.object({ repo: GitRepo.nullable(), running: z.string().nullable() }),
});

export const gitDiff = defineCommand({
  name: "git.diff",
  description:
    "Show one file's changes, a notebook's cell by cell. The index against the working tree, HEAD against the index with staged, base (a revision) against the working tree, or commit against its first parent (the file as that commit changed it). A .jsnb file is diffed cell by cell (rows matched by cell id, each with its source hunks, a type change, meta changes and its saved run's changes; the changed cells only, stats counting the rest); another text file as line hunks. A staged rename names its old path in renamedFrom. Narrow a notebook to one cell with cell; content adds both sides' full text and every row. Read a notebook's changes with this, not by diffing its JSON. digest (the working tree's and the staged diffs) names what both sides held: pass it to a stage, unstage or discard of one hunk or cell, which then refuses if either side changed since.",
  input: z.object({
    path: z.string().min(1),
    staged: z.boolean().default(false),
    base: z.string().min(1).optional(),
    commit: z.string().min(1).optional(),
    cell: z.string().min(1).optional(),
    content: z.boolean().default(false),
  }),
  output: z.object({
    path: z.string(),
    /** A staged rename's old path: the old side is read there. */
    renamedFrom: z.string().optional(),
    /** What the old side is: `HEAD`, `index`, a revision, or `none` for a new file. */
    from: z.string(),
    /** What the new side is: `index`, `worktree`, or `none` for a deleted file. */
    to: z.string(),
    kind: z.enum(["notebook", "text", "binary", "tooLarge", "submodule"]),
    /** A submodule's change: the commit each side records, null where that side has none. */
    submodule: z.object({ before: z.string().nullable(), after: z.string().nullable() }).optional(),
    /** Why a .jsnb file was diffed as text: a side that does not parse (conflict markers, broken JSON). */
    reason: z.literal("notebookUnreadable").optional(),
    /** What the two sides held when read, for a stage, unstage or discard of one change to check against. */
    digest: z.string().optional(),
    notebook: NotebookDiff.optional(),
    text: TextDiff.optional(),
    before: z.string().optional(),
    after: z.string().optional(),
  }),
});

export const gitStage = defineCommand({
  name: "git.stage",
  description:
    "Stage whole files (git add). Changes the index; an open notebook's unsaved edits are saved first, so what is staged is what the page shows.",
  input: z.object({ paths }),
  output: z.object({}),
  tags: { mutating: true, idempotent: true },
});

export const gitUnstage = defineCommand({
  name: "git.unstage",
  description:
    "Unstage whole files (git restore --staged). Changes the index; the working tree keeps its changes.",
  input: z.object({ paths }),
  output: z.object({}),
  tags: { mutating: true, idempotent: true },
});

const span = z
  .object({ from: z.number().int().positive(), to: z.number().int().positive() })
  .readonly();

/** One change of one file: a hunk of a text file, lines of it, or a notebook's cell, with the diff's digest. */
const change = {
  path: z.string().min(1),
  hunk: z.number().int().nonnegative().optional(),
  lines: z.object({ before: span.optional(), after: span.optional() }).readonly().optional(),
  cell: z.string().min(1).optional(),
  digest: z.string().min(1).optional(),
};

const changeHelp =
  "Name the change by exactly one of: hunk, its index (from 0) in the diff's text.hunks for a text file; lines, the removed lines whose old numbers fall in before and the added lines whose new numbers fall in after (from 1, both ends included); cell, a notebook cell's id (its whole change: source, type, meta, position and saved run; the rest of the file stays as it was). Pass the diff's digest: when either side changed since, it refuses with reason stale and changes nothing. A conflicted file, a binary or oversized one, a submodule and a symbolic link take whole-file commands only.";

export const gitStageChange = defineCommand({
  name: "git.stageChange",
  description: `Stage one hunk of a file, or one cell of a notebook. Changes the index only, through git apply --cached; the working tree is not touched, an open notebook's unsaved state included (what is staged is the change the diff of the working tree showed). ${changeHelp}`,
  input: z.object(change),
  output: z.object({}),
  tags: { mutating: true },
});

export const gitUnstageChange = defineCommand({
  name: "git.unstageChange",
  description: `Unstage one hunk of a file, or one cell of a notebook. Changes the index only, through git apply --cached --reverse; the working tree keeps the change. The change is named as in the staged diff (HEAD against the index). ${changeHelp}`,
  input: z.object(change),
  output: z.object({}),
  tags: { mutating: true },
});

export const gitDiscardChange = defineCommand({
  name: "git.discardChange",
  description: `Discard one hunk of a file, or one cell of a notebook. Changes the working tree: the change goes back to the index's version (git apply --reverse); an open notebook is saved first, then takes the file back by cell. Cannot be undone, so it refuses without confirm: true. A file whose line endings git converts takes a whole-file discard. ${changeHelp}`,
  input: z.object({ ...change, confirm: gitConfirm }),
  output: z.object({}),
  tags: { mutating: true, destructive: true },
});

export const gitDiscard = defineCommand({
  name: "git.discard",
  description:
    "Discard the changes to files. Changes the working tree: a tracked file going back to the index, an untracked one deleted; an open notebook is saved, then takes the file back by cell. Cannot be undone, so it refuses without confirm: true.",
  input: z.object({ paths, confirm: gitConfirm }),
  output: z.object({}),
  tags: { mutating: true, destructive: true },
});

export const gitCommit = defineCommand({
  name: "git.commit",
  description:
    "Commit the staged changes with a message (git commit). Changes the repository; hooks, signing and identity apply as in git commit. With all, stage every change under the workspace folder first. Open notebooks are saved first. amend replaces the last commit with the index (its message kept when message is left out); amending a commit the upstream already has needs confirm: true.",
  input: z.object({
    message: z.string().trim().optional(),
    all: z.boolean().default(false),
    amend: z.boolean().default(false),
    confirm: gitConfirm,
  }),
  output: z.object({ oid: z.string(), branch: z.string().nullable(), summary: z.string() }),
  tags: { mutating: true },
});

export const gitInit = defineCommand({
  name: "git.init",
  description:
    "Create a git repository in the workspace folder (git init). Changes the workspace; the user's init.defaultBranch and templates apply. Refuses when the folder is already in a repository.",
  input: z.object({}),
  output: z.object({ root: z.string(), branch: z.string().nullable() }),
  tags: { mutating: true },
});

const textconvState = z.object({
  /** Both parts are there: git's diff, log -p and show print notebooks through the driver. */
  installed: z.boolean(),
  /** The repository's own diff.nimbo.textconv command, or null. */
  command: z.string().nullable(),
  /** Whether a .gitattributes gives .jsnb files diff=nimbo (checked on a notebook path in the workspace folder). */
  attributes: z.boolean(),
  /** The .gitattributes file the line is in, relative to the workspace folder, or null. */
  attributesFile: z.string().nullable(),
});

export const gitTextconvStatus = defineCommand({
  name: "git.textconvStatus",
  description:
    "Say whether git shows notebooks through nimbo's readable text driver. Reads the repository's diff.nimbo.textconv config entry and whether a .gitattributes line gives *.jsnb diff=nimbo; installed is both. Writes nothing.",
  input: z.object({}),
  output: textconvState,
});

export const gitTextconvInstall = defineCommand({
  name: "git.textconvInstall",
  description:
    "Make git diff, log -p and show print notebooks as readable text. Writes two things: diff.nimbo.textconv (the command git runs on a notebook's blob, which prints its cells and leaves out saved outputs and noise) and diff.nimbo.xfuncname (hunk headers name the cell) in the repository's own config, and the line `*.jsnb diff=nimbo` in the workspace folder's .gitattributes (created when missing). command is the textconv command: by default the nimbo launcher found on the daemon's PATH, else `nimbo`, then ` textconv`. The app's own diffs never use it. Undo with the uninstall.",
  input: z.object({ command: z.string().trim().min(1).optional() }),
  output: textconvState,
  tags: { mutating: true, idempotent: true },
});

export const gitTextconvUninstall = defineCommand({
  name: "git.textconvUninstall",
  description:
    "Stop git printing notebooks through nimbo's text driver. Removes the repository config's diff.nimbo section and the `*.jsnb diff=nimbo` line from the workspace folder's .gitattributes (the file itself when nothing else is left in it).",
  input: z.object({}),
  output: textconvState,
  tags: { mutating: true, idempotent: true },
});
