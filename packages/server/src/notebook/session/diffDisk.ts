// notebook.compareDisk: compares an open notebook's file on disk against its in-memory session.
import type { z } from "zod";

import type { DiffCellSide, NotebookDiff, NotebookDocument, notebookCompareDisk } from "@jsnb/core";
import { createIdGenerator, diffNotebooks, parse, textDiff } from "@jsnb/core";

type CompareDiskOutput = z.input<typeof notebookCompareDisk.output>;

const strip = (side: DiffCellSide | undefined): DiffCellSide | undefined =>
  side === undefined
    ? undefined
    : { id: side.id, index: side.index, type: side.type, meta: side.meta };

export function withoutSources(diff: NotebookDiff): NotebookDiff {
  return {
    ...diff,
    rows: diff.rows.flatMap((row) => {
      if (row.status === "unchanged" && row.moved === undefined) return [];
      const before = strip(row.before);
      const after = strip(row.after);
      return [{ ...row, ...(before ? { before } : {}), ...(after ? { after } : {}) }];
    }),
  };
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

function documentOf(
  text: string | null,
  path: string,
  side: "before" | "after",
): NotebookDocument | null | undefined {
  if (text === null) return null;
  const ids = createIdGenerator(seeded(side === "before" ? 1 : 2));
  const parsed = parse(text, { ids, path });
  return parsed.ok ? parsed.value.doc : undefined;
}

export function diffDisk(
  input: { readonly path: string; readonly content: boolean },
  disk: string | null,
  session: string,
): CompareDiskOutput {
  const head = { path: input.path, from: disk === null ? "none" : "disk", to: "session" };
  const full = input.content ? { ...(disk === null ? {} : { before: disk }), after: session } : {};
  const left = documentOf(disk, input.path, "before");
  const right = documentOf(session, input.path, "after");
  if (left === undefined || right === undefined) {
    return {
      ...head,
      kind: "text",
      reason: "notebookUnreadable",
      text: textDiff(disk, session),
      ...full,
    };
  }
  const whole = diffNotebooks(left, right);
  return {
    ...head,
    kind: "notebook",
    notebook: input.content ? whole : withoutSources(whole),
    ...full,
  };
}
