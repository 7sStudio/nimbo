// Per-notebook transient UI and review state stored under `.nimbo/state/<hash>.json` (gitignored)
// so plain-text `.nimbo.ts` files stay clean of UI chrome (collapse flags, output views, agent review diffs).
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import type { CellId, FileCellMeta } from "@jsnb/core";
import { FileCellMeta as FileCellMetaSchema, splitCellMeta } from "@jsnb/core";

import { writeAtomically } from "../atomicWrite.js";
import { inOrder } from "../writeQueue.js";

const stateFile = (root: string, ref: string): string => {
  const digest = createHash("sha256").update(ref).digest("hex").slice(0, 16);
  return join(root, ".nimbo", "state", `${digest}.json`);
};

export type SidecarCellMap = ReadonlyMap<CellId, Partial<FileCellMeta>>;

/** Reads the transient per-cell metadata for `ref`, returning an empty map if missing or unreadable. */
export async function readSidecarState(root: string, ref: string): Promise<SidecarCellMap> {
  const path = stateFile(root, ref);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return new Map();
  }
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return new Map();
    const cells: unknown = Reflect.get(raw, "cells");
    if (typeof cells !== "object" || cells === null) return new Map();
    const out = new Map<CellId, Partial<FileCellMeta>>();
    for (const [id, entry] of Object.entries(cells)) {
      const checked = FileCellMetaSchema.safeParse(entry);
      if (!checked.success) continue;
      const { transient } = splitCellMeta(checked.data);
      if (Object.keys(transient).length > 0) {
        const parsed = FileCellMetaSchema.safeParse(transient);
        if (parsed.success) out.set(id, parsed.data);
      }
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Writes transient metadata for `cells` into `.nimbo/state/<hash>.json`, or removes the file when empty. */
export async function writeSidecarState(
  root: string,
  ref: string,
  cells: readonly { readonly id: CellId; readonly meta: Readonly<Record<string, unknown>> }[],
): Promise<void> {
  const path = stateFile(root, ref);
  const stored: Record<string, Record<string, unknown>> = {};
  for (const cell of cells) {
    const { transient } = splitCellMeta(cell.meta);
    if (Object.keys(transient).length > 0) stored[cell.id] = transient;
  }
  const hasEntries = Object.keys(stored).length > 0;
  const payload = hasEntries
    ? `${JSON.stringify({ version: 1, notebook: ref, cells: stored }, null, 2)}\n`
    : undefined;
  await inOrder(path, async () => {
    if (payload === undefined) {
      await rm(path, { force: true }).catch(() => undefined);
      return;
    }
    await mkdir(join(root, ".nimbo", "state"), { recursive: true });
    await writeAtomically(path, payload);
  });
}

/** Moves a notebook's sidecar state file when the notebook is renamed. */
export async function moveSidecarState(root: string, from: string, to: string): Promise<void> {
  const src = stateFile(root, from);
  const dst = stateFile(root, to);
  if (src === dst) return;
  const [first, second] = src < dst ? [src, dst] : [dst, src];
  await inOrder(first, () =>
    inOrder(second, async () => {
      await rename(src, dst).catch(() => undefined);
    }),
  );
}

/** Deletes a notebook's sidecar state file when the notebook is removed. */
export async function removeSidecarState(root: string, ref: string): Promise<void> {
  const path = stateFile(root, ref);
  await inOrder(path, async () => {
    await rm(path, { force: true }).catch(() => undefined);
  });
}

/** Waits for any queued sidecar state writes for `ref` to settle. */
export async function flushSidecarState(root: string, ref: string): Promise<void> {
  await inOrder(stateFile(root, ref), () => Promise.resolve());
}

/** Strips transient metadata keys while preserving durable and unknown keys. */
export function stripTransientMeta(meta: FileCellMeta): FileCellMeta {
  const { transient } = splitCellMeta(meta);
  const transientKeys = new Set(Object.keys(transient));
  if (transientKeys.size === 0) return meta;
  const kept = Object.fromEntries(Object.entries(meta).filter(([key]) => !transientKeys.has(key)));
  const parsed = FileCellMetaSchema.safeParse(kept);
  return parsed.success ? parsed.data : meta;
}

/** Copies transient metadata keys from `from` onto `base`. */
export function mergeTransientMeta(base: FileCellMeta, from: FileCellMeta): FileCellMeta {
  const { transient } = splitCellMeta(from);
  if (Object.keys(transient).length === 0) return base;
  const merged = { ...base, ...transient };
  const parsed = FileCellMetaSchema.safeParse(merged);
  return parsed.success ? parsed.data : base;
}
