// The stash of Source Control: push, list, apply, pop and drop. A stash is named by its index in
// git.stashList; passing its oid too makes a command refuse when the list changed meanwhile.
import { z } from "zod";

import { GitStashEntry } from "../model/gitHistory.js";
import { defineCommand } from "./define.js";
import { gitConfirm } from "./git.js";

const entry = z.object({
  index: z.number().int().nonnegative(),
  oid: z.string().min(1).optional(),
});

const applied = z.object({
  result: z.enum(["applied", "conflicts"]),
  /** The conflicted files under the workspace folder; a conflicted pop keeps its stash. */
  conflicts: z.array(z.string()).readonly(),
});

export const gitStash = defineCommand({
  name: "git.stash",
  description:
    "Stash the changes (git stash push). Changes the working tree; message names it, and untracked takes untracked files too. Open notebooks' unsaved edits are saved first, so the stash takes what the page shows; each file it rewrites is merged into its open notebook by cell after. Answers created: false when there was nothing to stash.",
  input: z.object({
    message: z.string().optional(),
    untracked: z.boolean().default(false),
  }),
  output: z.object({ created: z.boolean() }),
  tags: { mutating: true },
});

export const gitStashList = defineCommand({
  name: "git.stashList",
  description: "List the stashes, newest first. Index 0 is stash@{0}.",
  input: z.object({}),
  output: z.object({ stashes: z.array(GitStashEntry).readonly() }),
});

export const gitStashApply = defineCommand({
  name: "git.stashApply",
  description:
    "Apply a stash and keep it (git stash apply). Changes the working tree; changes it would overwrite make git refuse (reason localChanges); a conflict answers result conflicts. Open notebooks take their files' changes by cell.",
  input: entry,
  output: applied,
  tags: { mutating: true },
});

export const gitStashPop = defineCommand({
  name: "git.stashPop",
  description:
    "Apply a stash and drop it (git stash pop). Changes the working tree; a conflict keeps the stash (result conflicts). Open notebooks take their files' changes by cell.",
  input: entry,
  output: applied,
  tags: { mutating: true },
});

export const gitStashDrop = defineCommand({
  name: "git.stashDrop",
  description:
    "Delete a stash (git stash drop). Changes the repository; it cannot be undone, so it refuses without confirm: true.",
  input: entry.extend({ confirm: gitConfirm }),
  output: z.object({ oid: z.string() }),
  tags: { mutating: true, destructive: true },
});
