// A total order over grid cells, so a header click sorts numbers as numbers, dates as instants and text by code unit
// (stable on every machine, and cheap over 48 000 rows), absent cells last.
// Sort keys (including Date.parse for ISO date cells) are computed once per cell/node (Schwartzian transform +
// WeakMap memoization) rather than re-parsed on every comparator call.
import { leafText } from "./leaf.js";
import type { Cell } from "./records.js";
import type { WireKind } from "./wire.js";
import { textField } from "./wire.js";

const ranks: Partial<Record<WireKind, number>> = {
  number: 0,
  special: 0,
  bigint: 0,
  string: 1,
  date: 2,
  boolean: 3,
  null: 5,
  undefined: 5,
};

const rankOf = (cell: Cell): number => (cell.present ? (ranks[cell.kind] ?? 4) : 6);

export type SortKey = {
  readonly rank: number;
  readonly num: number;
  readonly text: string;
};

/** Weak cache of parsed timestamps per wire-form date node so Date.parse runs at most once per row. */
const parsedDates = new WeakMap<object, number>();

/** Weak cache of precomputed SortKeys per Cell instance (TanStack Table reuses one Cell per row during sorting). */
const cellKeys = new WeakMap<Cell, SortKey>();

/** The number a numeric cell stands for (bigints as the nearest double, NaN first). */
function numeric(node: unknown, kind: WireKind): number {
  if (typeof node === "number") return node;
  const value = Number(textField(node, "value"));
  return kind === "special" && Number.isNaN(value) ? Number.NEGATIVE_INFINITY : value;
}

function instant(node: unknown): number {
  if (typeof node === "object" && node !== null) {
    const cached = parsedDates.get(node);
    if (cached !== undefined) return cached;
    const ms = Date.parse(textField(node, "iso") ?? "");
    const value = Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
    parsedDates.set(node, value);
    return value;
  }
  const ms = Date.parse(textField(node, "iso") ?? "");
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/** Precomputes a comparable SortKey for a single cell (numbers, instants, booleans, or code-unit text). */
export function sortKey(cell: Cell): SortKey {
  const cached = cellKeys.get(cell);
  if (cached !== undefined) return cached;
  const rank = rankOf(cell);
  let key: SortKey;
  if (!cell.present) {
    key = { rank, num: 0, text: "" };
  } else if (rank === 0) {
    key = { rank, num: numeric(cell.node, cell.kind), text: "" };
  } else if (rank === 2) {
    key = { rank, num: instant(cell.node), text: "" };
  } else if (rank === 3) {
    key = { rank, num: Number(cell.node === true), text: "" };
  } else {
    key = { rank, num: 0, text: leafText(cell.node, cell.kind) };
  }
  cellKeys.set(cell, key);
  return key;
}

/** Orders two precomputed SortKeys. */
export function compareSortKeys(a: SortKey, b: SortKey): number {
  const rank = a.rank - b.rank;
  if (rank !== 0 || a.rank === 6) return rank;
  if (a.rank === 0 || a.rank === 2 || a.rank === 3) {
    const order = a.num - b.num;
    return Number.isNaN(order) ? 0 : Math.sign(order);
  }
  return a.text < b.text ? -1 : Number(a.text > b.text);
}

/** Orders two cells: numbers, then strings, dates, booleans, everything else, null and undefined, absent last. */
export function compareCells(a: Cell, b: Cell): number {
  return compareSortKeys(sortKey(a), sortKey(b));
}

/**
 * Sorts `rows` by a cell selector using a Schwartzian transform: precomputes each row's SortKey (including
 * `Date.parse` for date columns) once in O(N) before sorting.
 */
export function sortRows<T>(rows: readonly T[], cellAt: (row: T) => Cell, descending = false): T[] {
  const direction = descending ? -1 : 1;
  const keyed = rows.map((row, index) => ({ row, index, key: sortKey(cellAt(row)) }));
  keyed.sort((a, b) => compareSortKeys(a.key, b.key) * direction || a.index - b.index);
  return keyed.map((entry) => entry.row);
}
