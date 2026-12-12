// Read-only git status and diff shapes for git.info and git.diff.
import { z } from "zod";

export const GitNotebookStatus = z.enum(["clean", "modified", "untracked", "outside"]);
export type GitNotebookStatus = z.infer<typeof GitNotebookStatus>;

export const GitInfo = z.object({
  inRepo: z.boolean(),
  branch: z.string().nullable(),
  detached: z.boolean(),
  dirty: z.boolean(),
  changedCount: z.number().int().nonnegative(),
  notebookStatus: GitNotebookStatus.nullable(),
  branches: z.array(z.string()).readonly(),
});
export type GitInfo = z.infer<typeof GitInfo>;

export const GitDiff = z.object({
  ref: z.string(),
  label: z.string(),
  before: z.string(),
  after: z.string(),
  existsInRef: z.boolean(),
});
export type GitDiff = z.infer<typeof GitDiff>;
