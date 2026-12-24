// The local history commands: a notebook's versions, what each changed, and bringing one, a cell or a deleted notebook
// back. Clearing is the page's alone: no agent is given a way to erase what it did.
import { z } from "zod";

import { NotebookDiff } from "../model/gitDiff.js";
import { DeletedCell, DeletedNotebook, HistoryVersion } from "../model/history.js";
import { CellId, NotebookRef } from "../model/ids.js";
import { defineCommand } from "./define.js";

const version = z.number().int().positive();

export const historyList = defineCommand({
  name: "history.list",
  description:
    "List the notebook's earlier versions, the latest first. Each says when, who (user, agent or another program) and what changed. cell keeps those that changed it, query those whose changed or deleted code holds that text; before pages back.",
  input: z.object({
    notebook: NotebookRef,
    cell: CellId.optional(),
    query: z.string().min(1).max(500).optional(),
    before: version.optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  output: z.object({ versions: z.array(HistoryVersion), more: z.boolean() }),
});

export const historyDiff = defineCommand({
  name: "history.diff",
  description:
    "Show what a version changed, or how it differs from the notebook now. Compared with the version before it, or with against now, with the notebook as it is: what restoring that version would undo. The hunks say what changed; content adds each cell's whole source.",
  input: z.object({
    notebook: NotebookRef,
    version,
    against: z.enum(["previous", "now"]).default("previous"),
    cell: CellId.optional(),
    content: z.boolean().default(false),
  }),
  output: z.object({
    version: HistoryVersion,
    against: z.enum(["previous", "now"]),
    notebook: NotebookDiff,
  }),
});

export const historyRestore = defineCommand({
  name: "history.restore",
  description:
    "Bring back the notebook, or some of its cells, as a version had them. Makes a new version, so it can be undone. cells: only those, a deleted one put back in its place. kept: left as they are, history has not their whole code; masked: back with *** for a secret.",
  input: z.object({
    notebook: NotebookRef,
    version,
    cells: z.array(CellId).min(1).optional(),
  }),
  output: z.object({
    changed: z.array(CellId),
    kept: z.array(CellId),
    masked: z.array(CellId),
    /** The version the restore made, null when it changed nothing. */
    version: version.nullable(),
    /** The version that has the notebook as it was: restoring it undoes the restore. */
    before: version,
  }),
  tags: { mutating: true, idempotent: true },
});

export const historyDeletedCells = defineCommand({
  name: "history.deletedCells",
  description:
    "List the cells deleted from the notebook, the latest first. Each with its code and the last version that held it: history.restore with that version and the cell brings it back.",
  input: z.object({ notebook: NotebookRef, limit: z.number().int().min(1).max(200).default(50) }),
  output: z.object({ cells: z.array(DeletedCell) }),
});

export const historyDeletedNotebooks = defineCommand({
  name: "history.deletedNotebooks",
  description:
    "List the workspace's deleted notebooks that history still holds. The latest first, those deleted outside nimbo included.",
  input: z.object({}),
  output: z.object({ notebooks: z.array(DeletedNotebook) }),
});

export const historyRestoreNotebook = defineCommand({
  name: "history.restoreNotebook",
  description:
    "Write a deleted notebook's file again, as it last was. Its id comes from the list of deleted notebooks. The path is its old one, or to; a number is added when a file is there. masked names the cells with *** where a secret was, or empty when too large to keep.",
  input: z.object({ id: z.number().int().positive(), to: NotebookRef.optional() }),
  /** `masked`: the cells whose code did not come back whole. */
  output: z.object({ path: z.string(), masked: z.array(CellId) }),
  tags: { mutating: true },
});

export const historyClear = defineCommand({
  name: "history.clear",
  description: "Erase the notebook's history. The notebook itself stays as it is.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({}),
  tags: { destructive: true, internal: true },
});

export const historyForgetNotebook = defineCommand({
  name: "history.forgetNotebook",
  description: "Erase a deleted notebook from history, for good.",
  input: z.object({ id: z.number().int().positive() }),
  output: z.object({}),
  tags: { destructive: true, internal: true },
});
