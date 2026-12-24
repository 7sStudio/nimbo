// Local history: the versions of a notebook nimbo keeps on this machine by itself, each with who made it and what it
// changed, and the deleted cells and notebooks that can still come back.
import { z } from "zod";

import { CellType } from "./cell.js";
import { CellId } from "./ids.js";

/** What a version did to one cell; `edited` is its code, its type or its title. */
export const HistoryChange = z
  .object({
    cell: CellId,
    change: z.enum(["added", "edited", "deleted"]),
    type: CellType,
    /** The cell's name then, as its header said it; "" for code that names nothing. */
    name: z.string(),
    /** Lines added and removed. */
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
  })
  .readonly();
export type HistoryChange = z.infer<typeof HistoryChange>;

/** `first`: the notebook as history found it; `edit`: changes; `restore`: an earlier version brought back; `undo`: an
 * agent's changes undone. */
export const HistoryKind = z.enum(["first", "edit", "restore", "undo"]);
export type HistoryKind = z.infer<typeof HistoryKind>;

export const HistoryVersion = z
  .object({
    /** Grows with time; a later version has a higher one. */
    id: z.number().int().positive(),
    at: z.string(),
    kind: HistoryKind,
    /** `external`: another program changed the file. */
    by: z.enum(["user", "agent", "external"]),
    agent: z.string().optional(),
    /** The chat turn that made it, and what was asked. */
    run: z.string().optional(),
    prompt: z.string().optional(),
    /** The version a `restore` brought back. */
    from: z.number().int().positive().optional(),
    /** The version before it; null for the oldest one kept. */
    previous: z.number().int().positive().nullable(),
    changes: z.array(HistoryChange).readonly(),
    /** The cells' order changed. */
    moved: z.boolean(),
    /** The notebook has not changed since. */
    latest: z.boolean(),
  })
  .readonly();
export type HistoryVersion = z.infer<typeof HistoryVersion>;

/** A cell the notebook no longer has, as it was in `version`, the last one that held it. */
export const DeletedCell = z
  .object({
    cell: CellId,
    type: CellType,
    name: z.string(),
    source: z.string(),
    at: z.string(),
    by: z.enum(["user", "agent", "external"]),
    agent: z.string().optional(),
    version: z.number().int().positive(),
  })
  .readonly();
export type DeletedCell = z.infer<typeof DeletedCell>;

/** A notebook whose file is gone, kept in history under `id`. */
export const DeletedNotebook = z
  .object({
    id: z.number().int().positive(),
    path: z.string(),
    at: z.string(),
    cells: z.number().int().nonnegative(),
  })
  .readonly();
export type DeletedNotebook = z.infer<typeof DeletedNotebook>;
