// The separate changes of an agent edit's review, and what deciding one of them makes: kept, it joins the code the
// edit is compared with; undone, its lines go back to what they were. The other changes stay to review either way.
import type { DiffLine } from "./lineDiff.js";
import { lineDiff } from "./lineDiff.js";

export type ReviewChange = {
  /** The line of the code now that names the change: its first added line, or for lines only removed the line that
   * follows them, one past the last line when they were removed at the end. */
  readonly line: number;
  readonly removed: readonly string[];
  readonly added: readonly string[];
};

/** What a review compares, after a change of it was decided. */
export type Reviewed = { readonly previousSource: string; readonly source: string };

type Run = { readonly change: ReviewChange | null; readonly lines: readonly DiffLine[] };

/** The diff as runs of kept lines (no change) and of changed ones. */
function runsOf(before: string, after: string): readonly Run[] {
  const runs: { change: ReviewChange | null; lines: DiffLine[] }[] = [];
  let next = 1; // the line of `after` the next kept or added line has
  for (const line of lineDiff(before, after)) {
    const last = runs.at(-1);
    const kept = line.kind === "same";
    if (last !== undefined && (last.change === null) === kept) last.lines.push(line);
    else runs.push({ change: kept ? null : { line: next, removed: [], added: [] }, lines: [line] });
    if (line.kind !== "removed") next = line.after + 1;
  }
  return runs.map(({ change, lines }) => {
    if (change === null) return { change, lines };
    const texts = (kind: DiffLine["kind"]) =>
      lines.filter((line) => line.kind === kind).map((line) => line.text);
    return { change: { ...change, removed: texts("removed"), added: texts("added") }, lines };
  });
}

/** The changes from `before` to `after`, each a run of changed lines with kept lines around it. */
export const reviewChanges = (before: string, after: string): readonly ReviewChange[] =>
  runsOf(before, after).flatMap(({ change }) => (change === null ? [] : [change]));

/** The change `line` of the code now belongs to: one of its added lines, or the line that names it. */
export const changeAt = (
  changes: readonly ReviewChange[],
  line: number,
): ReviewChange | undefined =>
  changes.find(
    (change) => line >= change.line && line < change.line + Math.max(change.added.length, 1),
  );

/** Keeps or undoes the change at `line`; null when no change is there. */
export function decideChange(
  { previousSource, source }: Reviewed,
  line: number,
  decision: "keep" | "undo",
): Reviewed | null {
  const runs = runsOf(previousSource, source);
  const decided = changeAt(
    runs.flatMap(({ change }) => (change === null ? [] : [change])),
    line,
  );
  if (decided === undefined) return null;
  const without = (kind: "added" | "removed", settled: "added" | "removed"): string =>
    runs
      .flatMap(({ change, lines }) =>
        lines.filter((each) => each.kind !== (change === decided ? settled : kind)),
      )
      .map((each) => each.text)
      .join("\n");
  return decision === "keep"
    ? { previousSource: without("added", "removed"), source }
    : { previousSource, source: without("removed", "added") };
}
