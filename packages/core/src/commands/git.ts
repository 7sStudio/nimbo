// Read-only git commands: repository status (git.info) and comparing a notebook against a git ref (git.diff).
import { z } from "zod";

import { GitDiff, GitInfo } from "../model/git.js";
import { NotebookRef } from "../model/ids.js";
import { defineCommand } from "./define.js";

export const gitInfo = defineCommand({
  name: "git.info",
  description:
    "Show read-only git branch, dirty count, and local branches for the workspace. Also reports the active notebook's working-tree status when given. Read-only.",
  input: z.object({
    notebook: NotebookRef.optional(),
  }),
  output: GitInfo,
});

export const gitDiff = defineCommand({
  name: "git.diff",
  description:
    "Compare a notebook against a git revision without modifying the repository. Reads the baseline from the requested ref (default HEAD) and the live session or file on disk. Read-only.",
  input: z.object({
    notebook: NotebookRef,
    ref: z.string().min(1).max(200).optional(),
  }),
  output: GitDiff,
});
