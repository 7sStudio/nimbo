// adoptIds: a file whose cells lost their ids (written by hand, by another program or by an agent) read again beside
// the cells it was made from. Each cell the parser had to name takes the id of the cell it is: the one with the same
// code, else, between two cells that are known, the one most like it, so an edit stays an edit and never a copy.
import type { DocumentCell } from "./schema.js";

const linesOf = (source: string): Set<string> =>
  new Set(source.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()])));

/** How much of two sources' lines are the same: 0 for none, 1 for all. */
function likeness(a: string, b: string): number {
  const left = linesOf(a);
  const right = linesOf(b);
  if (left.size === 0 || right.size === 0) return 0;
  const shared = [...left].filter((line) => right.has(line)).length;
  return shared / Math.max(left.size, right.size);
}

type Match = Map<number, number>;

/** The unnamed cells with the same type and source as a free reference cell, the nearest in order first. */
function sameCode(
  cells: readonly DocumentCell[],
  unnamed: readonly number[],
  reference: readonly DocumentCell[],
  free: Set<number>,
): Match {
  const found: Match = new Map();
  let from = 0;
  for (const at of unnamed) {
    const cell = cells[at];
    const same = [...free].filter(
      (index) => reference[index]?.type === cell?.type && reference[index]?.source === cell?.source,
    );
    const pick = same.find((index) => index >= from) ?? same[0];
    if (pick === undefined) continue;
    found.set(at, pick);
    free.delete(pick);
    from = pick + 1;
  }
  return found;
}

/** The nearest known reference index before (`step` -1) or after (1) the cell at `at`. */
function known(at: number, step: 1 | -1, length: number, matched: Match): number | undefined {
  for (let index = at + step; index >= 0 && index < length; index += step) {
    const found = matched.get(index);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** `cells` with the ids of `reference` for those in `fresh` (the ids the parser made up) that are its cells. */
export function adoptIds(
  cells: readonly DocumentCell[],
  fresh: ReadonlySet<string>,
  reference: readonly DocumentCell[],
): readonly DocumentCell[] {
  if (fresh.size === 0 || reference.length === 0) return cells;
  const places = new Map(reference.map((cell, index) => [cell.id, index]));
  const matched: Match = new Map();
  const unnamed: number[] = [];
  cells.forEach((cell, at) => {
    if (fresh.has(cell.id)) unnamed.push(at);
    else {
      const place = places.get(cell.id);
      if (place !== undefined) matched.set(at, place);
    }
  });
  const taken = new Set(matched.values());
  const free = new Set([...reference.keys()].filter((index) => !taken.has(index)));
  for (const [at, index] of sameCode(cells, unnamed, reference, free)) matched.set(at, index);

  for (const at of unnamed) {
    if (matched.has(at)) continue;
    const cell = cells[at];
    if (cell === undefined) continue;
    const after = known(at, -1, cells.length, matched) ?? -1;
    const before = known(at, 1, cells.length, matched) ?? reference.length;
    const between = [...free].filter(
      (index) => index > after && index < before && reference[index]?.type === cell.type,
    );
    const rivals = unnamed.filter(
      (other) =>
        !matched.has(other) &&
        cells[other]?.type === cell.type &&
        (known(other, -1, cells.length, matched) ?? -1) === after,
    );
    const best = between
      .map((index) => ({ index, like: likeness(cell.source, reference[index]?.source ?? "") }))
      .reduce<{ index: number; like: number } | undefined>(
        (top, each) => (top === undefined || each.like > top.like ? each : top),
        undefined,
      );
    // nothing alike is still the same cell rewritten when no other cell could be it
    if (best === undefined || (best.like === 0 && rivals.length > between.length)) continue;
    matched.set(at, best.index);
    free.delete(best.index);
  }
  return cells.map((cell, at) => {
    const index = fresh.has(cell.id) ? matched.get(at) : undefined;
    const id = index === undefined ? undefined : reference[index]?.id;
    return id === undefined ? cell : { ...cell, id };
  });
}
