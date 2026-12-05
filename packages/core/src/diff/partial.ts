// One change of a diff taken alone, as a stage, an unstage or a discard of one hunk or one cell needs it: the text of
// one side with only the chosen change applied to it (or taken back from the other side). A text's change is a hunk of
// git.diff's text hunks, or the changed lines inside two line ranges (a diff editor's chunk); a notebook's is one cell's
// whole change (its source, type, meta, position and saved run), the file around it left as that side has it.
import type { DiffLine } from "../analysis/lineDiff.js";
import { CellNotFound } from "../errors/api.js";
import type { DocumentCell, NotebookDocument, SavedRun } from "../format/schema.js";
import type { DiffRow } from "../model/gitDiff.js";
import { diffNotebooks } from "./notebookDiff.js";
import { diffLines, hunksOf } from "./textDiff.js";

/** Line numbers from 1, both ends included. */
export type LineSpan = { readonly from: number; readonly to: number };

/** Which lines of a text diff to take: a hunk by its index in the diff's hunks, or the removed lines whose old numbers
 * and the added lines whose new numbers fall in the spans. */
export type LinePick =
  | { readonly hunk: number }
  | { readonly lines: { readonly before?: LineSpan; readonly after?: LineSpan } };

/** `before` with the picked changes applied, or `after` with them taken back. */
export type Onto = "before" | "after";

const within = (span: LineSpan | undefined, line: number): boolean =>
  span !== undefined && line >= span.from && line <= span.to;

/** The changed lines `pick` names; a hunk past the last is a RangeError. */
function pickedLines(lines: readonly DiffLine[], pick: LinePick): ReadonlySet<DiffLine> {
  if ("hunk" in pick) {
    const hunks = hunksOf(lines);
    const hunk = hunks[pick.hunk];
    if (hunk === undefined)
      throw new RangeError(
        `hunk ${String(pick.hunk)}: the diff has ${String(hunks.length)} hunk${hunks.length === 1 ? "" : "s"}`,
      );
    return new Set(hunk.filter((line) => line.kind !== "same"));
  }
  const { before, after } = pick.lines;
  return new Set(
    lines.filter((line) =>
      line.kind === "removed"
        ? within(before, line.before)
        : line.kind === "added" && within(after, line.after),
    ),
  );
}

/**
 * The text of one side with the changes `pick` names moved across: onto `before`, `before` with them applied (a stage);
 * onto `after`, `after` with them taken back (an unstage of the index's side, a discard of the working tree's). The
 * lines git.diff's hunks are made of, so a hunk index means what that diff showed. Null and "" are both no text.
 */
export function pickText(
  before: string | null,
  after: string | null,
  pick: LinePick,
  onto: Onto,
): string {
  const { lines, ending } = diffLines(before, after);
  const picked = pickedLines(lines, pick);
  const kept = lines.filter((line) => {
    if (line.kind === "same") return true;
    const moved = picked.has(line);
    // a removed line stays on the old side unless picked; an added one joins it only when picked
    return line.kind === "removed" ? (onto === "before") !== moved : (onto === "before") === moved;
  });
  if (kept.length === 0) return "";
  const oneSide = lines.every((line) => line.kind === lines[0]?.kind && line.kind !== "same");
  if (!oneSide) return `${kept.map((line) => line.text).join("\n")}${ending}`;
  // a new or deleted file's lines each end in a newline but its last, when the file has none there
  const number = (line: DiffLine) => (line.kind === "added" ? line.after : line.before);
  return kept
    .map((line) => `${line.text}${number(line) < lines.length || ending !== "" ? "\n" : ""}`)
    .join("");
}

/** Whether `pick` names any change at all. */
export function picksAny(before: string | null, after: string | null, pick: LinePick): boolean {
  return pickedLines(diffLines(before, after).lines, pick).size > 0;
}

const rowOf = (rows: readonly DiffRow[], cell: string): DiffRow | undefined =>
  rows.find((row) => row.before?.id === cell || row.after?.id === cell);

/** Where a cell of `to` goes in `cells` (cells of `from`): after the nearest earlier cell of `to` whose match is there,
 * else before the nearest later one, else at the end. */
function placeIn(
  cells: readonly DocumentCell[],
  from: readonly DocumentCell[],
  pairs: ReadonlyMap<number, number>,
  at: number,
  count: number,
): number {
  const inCells = (fresh: number): number => {
    const old = pairs.get(fresh);
    const match = old === undefined ? undefined : from[old];
    return match === undefined ? -1 : cells.indexOf(match);
  };
  for (let fresh = at - 1; fresh >= 0; fresh -= 1) {
    const found = inCells(fresh);
    if (found !== -1) return found + 1;
  }
  for (let fresh = at + 1; fresh < count; fresh += 1) {
    const found = inCells(fresh);
    if (found !== -1) return found;
  }
  return cells.length;
}

/** The saved runs once `cell`'s run is `run` (none: removed); undefined stays undefined while there is nothing to keep. */
function runsWith(
  runs: Readonly<Record<string, SavedRun>> | undefined,
  drop: string | undefined,
  add: { readonly id: string; readonly run: SavedRun | undefined } | undefined,
): Readonly<Record<string, SavedRun>> | undefined {
  if (runs === undefined && add?.run === undefined) return undefined;
  const next: Record<string, SavedRun> = { ...runs };
  if (drop !== undefined) Reflect.deleteProperty(next, drop);
  if (add?.run !== undefined) next[add.id] = add.run;
  return next;
}

/** A row seen from the other side: its sides swapped. */
function mirrored(row: DiffRow): DiffRow {
  const { before, after, ...rest } = row;
  return {
    ...rest,
    ...(after === undefined ? {} : { before: after }),
    ...(before === undefined ? {} : { after: before }),
  };
}

/**
 * One side with the change of one cell between `before` and `after` moved across, as the diff of the two shows it:
 * onto `before`, the change applied (an added cell placed after the cells it follows in `after`, a removed one taken
 * out, a modified or moved one replaced by its new side in its new place, its saved run following it); onto `after`,
 * the change taken back the same way. Everything else (the other cells, the header) stays as that side has it. A
 * missing side is a notebook made of the other's header; the answer is null when it ends with no cell and the other
 * side does not exist (a stage of a deleted notebook's last cell, an unstage of an added one's). CellNotFound when no
 * changed row names `cell`.
 */
export function pickCell(
  before: NotebookDocument | null,
  after: NotebookDocument | null,
  cell: string,
  onto: Onto,
): NotebookDocument | null {
  const diff = diffNotebooks(before, after);
  const found = rowOf(diff.rows, cell);
  if (found === undefined || (found.status === "unchanged" && found.moved === undefined))
    throw new CellNotFound({ cell });
  const forward = onto === "before";
  const rows = forward ? diff.rows : diff.rows.map(mirrored);
  const row = forward ? found : mirrored(found);
  const from = forward ? before : after;
  const to = forward ? after : before;
  const base: NotebookDocument = from ?? {
    version: to?.version ?? 1,
    ...(to?.jsnb === undefined ? {} : { jsnb: to.jsnb }),
    cells: [],
    ...(to?.outputs === undefined ? {} : { outputs: {} }),
    extra: to?.extra ?? {},
  };
  const old = row.before === undefined ? undefined : base.cells[row.before.index];
  const cells = base.cells.filter((each) => each !== old);
  const fresh = row.after === undefined ? undefined : to?.cells[row.after.index];
  if (fresh !== undefined && row.after !== undefined) {
    const pairs = new Map(
      rows.flatMap((each) =>
        each.before !== undefined && each.after !== undefined
          ? [[each.after.index, each.before.index] as const]
          : [],
      ),
    );
    const inPlace = old !== undefined && row.moved === undefined;
    const at = inPlace
      ? base.cells.indexOf(old)
      : placeIn(cells, base.cells, pairs, row.after.index, to?.cells.length ?? 0);
    cells.splice(at, 0, fresh);
  }
  const outputs = runsWith(
    base.outputs,
    old?.id,
    fresh === undefined ? undefined : { id: fresh.id, run: to?.outputs?.[fresh.id] },
  );
  if (cells.length === 0 && to === null) return null;
  return {
    version: base.version,
    ...(base.jsnb === undefined ? {} : { jsnb: base.jsnb }),
    cells,
    ...(outputs === undefined ? {} : { outputs }),
    extra: base.extra,
  };
}
