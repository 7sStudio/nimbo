// Ranked fuzzy @-mention candidate builder, scorer, and category grouper for the Agent chat composer.
import type { AgentMention, Binding, Cell, CellId, Diagnostic, Execution } from "@jsnb/core";

import type { CellDisplayMeta } from "../agent/cellMeta";
import { cellDisplayMeta, cellFirstLine, cellHasError } from "../agent/cellMeta";
import type { GraphEntry } from "../store/mirror";

type MentionGroupKey = "cells" | "notebook" | "variables" | "files";

export type MentionToken = {
  readonly start: number;
  readonly end: number;
  readonly query: string;
};

export type MentionCandidate = {
  readonly key: string;
  readonly kind: AgentMention["kind"];
  readonly group: MentionGroupKey;
  readonly label: string;
  readonly chipLabel: string;
  readonly detail: string;
  readonly mention: AgentMention;
  readonly cellMeta?: CellDisplayMeta;
  readonly firstLine?: string;
  readonly symbols?: readonly string[];
  readonly errorCount?: number;
  readonly hasError?: boolean;
};

type MentionGroupEntry = {
  readonly item: MentionCandidate;
  readonly flatIndex: number;
};

export type MentionGroup = {
  readonly key: MentionGroupKey;
  readonly label: string;
  readonly items: readonly MentionGroupEntry[];
};

export type MentionPickerSource = {
  readonly cells: readonly Cell[];
  readonly names: ReadonlyMap<CellId, string>;
  readonly diagnostics: ReadonlyMap<CellId, readonly Diagnostic[]>;
  readonly executions?: ReadonlyMap<CellId, Execution>;
  readonly graph: ReadonlyMap<CellId, GraphEntry>;
  readonly liveBindings: readonly Binding[];
  readonly notebooks: readonly { readonly path: string }[];
  readonly currentPath?: string;
};

const MENTION_TRIGGER_RE = /(?:^|\s)@([^\s@]*)$/u;

const GROUP_ORDER: readonly MentionGroupKey[] = ["cells", "notebook", "variables", "files"];

const GROUP_LABELS: Readonly<Record<MentionGroupKey, string>> = {
  cells: "Cells",
  notebook: "Notebook",
  variables: "Variables",
  files: "Files",
};

const DEFAULT_LIMIT = 20;

/** Extracts the active @query token immediately before `caret`, or null if none. */
export function extractMentionToken(text: string, caret: number): MentionToken | null {
  const before = text.slice(0, caret);
  const match = MENTION_TRIGGER_RE.exec(before);
  if (match === null) return null;
  const query = match[1] ?? "";
  return {
    start: caret - query.length - 1,
    end: caret,
    query,
  };
}

function isWordBoundary(target: string, index: number): boolean {
  if (index === 0) return true;
  const prev = target[index - 1] ?? "";
  const cur = target[index] ?? "";
  if (/[\s\-_/.:]/u.test(prev)) return true;
  return /[a-z0-9]/u.test(prev) && /[A-Z]/u.test(cur);
}

/**
 * Case-insensitive fuzzy match score in [0, 1000]:
 * exact (1000) > prefix (800+) > word-boundary substring (650+) > substring (500+) > subsequence (1..400).
 * Returns 0 when `rawQuery` does not match `rawTarget`.
 */
export function fuzzyMatchScore(rawQuery: string, rawTarget: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (query === "" || rawTarget === "") return 0;
  const lower = rawTarget.toLowerCase();

  if (lower === query) return 1000;
  if (lower.startsWith(query)) {
    return 800 + Math.max(0, 100 - (lower.length - query.length));
  }

  const subIndex = lower.indexOf(query);
  if (subIndex !== -1) {
    const boundary = isWordBoundary(rawTarget, subIndex);
    const base = boundary ? 650 : 500;
    return Math.max(base - 150, base - subIndex * 2);
  }

  // Ordered subsequence match with bonuses for consecutive runs and word boundaries.
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let lastMatch = -2;

  for (let ti = 0; ti < lower.length && qi < query.length; ti += 1) {
    if (lower[ti] !== query[qi]) {
      consecutive = 0;
      continue;
    }
    if (ti === lastMatch + 1) {
      consecutive += 1;
      score += 18 + Math.min(consecutive * 4, 24);
    } else {
      consecutive = 0;
      const gapPenalty = lastMatch >= 0 ? Math.min((ti - lastMatch - 1) * 2, 16) : 0;
      score += Math.max(4, 14 - gapPenalty);
    }
    if (isWordBoundary(rawTarget, ti)) score += 20;
    lastMatch = ti;
    qi += 1;
  }

  if (qi < query.length) return 0;
  return Math.min(400, Math.max(1, score - Math.floor((lower.length - query.length) / 3)));
}

function bestScore(query: string, values: readonly string[]): number {
  let best = 0;
  for (const value of values) {
    if (value === "") continue;
    const score = fuzzyMatchScore(query, value);
    if (score > best) best = score;
  }
  return best;
}

/**
 * Scores a mention candidate against `rawQuery`.
 * Cell tier hierarchy: exact cell-N / prefix > cell title/heading > export/symbol > first-line / ID.
 */
export function scoreMentionCandidate(candidate: MentionCandidate, rawQuery: string): number {
  const query = rawQuery.trim().toLowerCase().replace(/^@/u, "");
  if (query === "") return 1;

  if (candidate.kind === "cell" && candidate.cellMeta !== undefined) {
    const meta = candidate.cellMeta;
    const tagNoAt = meta.tag.slice(1).toLowerCase(); // "cell-2"
    const indexStr = String(meta.index);

    // Tier 1: exact cell-N or index match
    if (query === tagNoAt || query === indexStr || query === `cell ${indexStr}`) {
      return 6000;
    }
    // Tier 2: prefix match on cell-N or numeric index
    if (tagNoAt.startsWith(query) || `cell ${indexStr}`.startsWith(query)) {
      return 5000 + Math.max(0, 100 - (tagNoAt.length - query.length));
    }
    if (/^\d+$/u.test(query) && indexStr.startsWith(query)) {
      return 4800 + Math.max(0, 100 - (indexStr.length - query.length));
    }

    // Tier 3: cell title / heading
    const titleScore = fuzzyMatchScore(query, meta.title);
    if (titleScore > 0) return 3000 + titleScore;

    // Tier 4: cell exports & defined symbols
    const symbolScore = bestScore(query, candidate.symbols ?? []);
    if (symbolScore > 0) return 2000 + symbolScore;

    // Tier 5: first line, cell ID, or cell type
    const fallbackScore = bestScore(query, [candidate.firstLine ?? "", meta.id, meta.type]);
    if (fallbackScore > 0) return 1000 + fallbackScore;

    return 0;
  }

  if (candidate.kind === "errors") {
    const errorBonus = (candidate.errorCount ?? 0) > 0 ? 150 : 0;
    if (query === "errors" || query === "error") return 6100 + errorBonus;
    const primary = bestScore(query, ["errors", "diagnostics", "problems", "failing"]);
    if (primary > 0) return 4200 + primary + errorBonus;
    return 0;
  }

  if (candidate.kind === "variable") {
    const nameScore = fuzzyMatchScore(query, candidate.chipLabel);
    if (nameScore > 0) return 3500 + nameScore;
    const detailScore = fuzzyMatchScore(query, candidate.detail);
    if (detailScore > 0) return 1200 + detailScore;
    return 0;
  }

  // file
  const path = candidate.chipLabel;
  const basename = path.split("/").at(-1) ?? path;
  const fileScore = Math.max(fuzzyMatchScore(query, basename), fuzzyMatchScore(query, path));
  if (fileScore > 0) return 3200 + fileScore;
  const detailScore = fuzzyMatchScore(query, candidate.detail);
  if (detailScore > 0) return 1100 + detailScore;
  return 0;
}

/** Builds all structured mention candidates across Cells, Notebook (@errors), Variables, and Files. */
export function buildMentionCandidates(source: MentionPickerSource): readonly MentionCandidate[] {
  const items: MentionCandidate[] = [];
  let errorCells = 0;
  let diagnosticTotal = 0;

  for (let i = 0; i < source.cells.length; i += 1) {
    const cell = source.cells[i];
    if (cell === undefined) continue;
    const diagCount = source.diagnostics.get(cell.id)?.length ?? 0;
    diagnosticTotal += diagCount;
    const execHasError = source.executions?.get(cell.id)?.error !== undefined;
    const hasErr = cellHasError(cell, diagCount) || execHasError;
    if (hasErr) errorCells += 1;

    const meta = cellDisplayMeta(cell, i + 1, source.names.get(cell.id), diagCount);
    const resolvedMeta: CellDisplayMeta =
      hasErr && !meta.hasError ? { ...meta, hasError: true } : meta;

    const graphEntry = source.graph.get(cell.id);
    const symbols =
      graphEntry === undefined ? [] : [...new Set([...graphEntry.exports, ...graphEntry.defines])];

    items.push({
      key: `cell:${cell.id}`,
      kind: "cell",
      group: "cells",
      label: resolvedMeta.tag,
      chipLabel: resolvedMeta.tag.slice(1),
      detail: resolvedMeta.title !== "" ? resolvedMeta.title : cell.type,
      mention: { kind: "cell", cell: cell.id },
      cellMeta: resolvedMeta,
      firstLine: cellFirstLine(cell.source),
      symbols,
      hasError: resolvedMeta.hasError,
    });
  }

  const totalErrorSignal = errorCells > 0 ? errorCells : diagnosticTotal;
  const errorsDetail =
    totalErrorSignal > 0
      ? `${String(errorCells)} ${errorCells === 1 ? "failing cell" : "failing cells"}`
      : "Current notebook errors & diagnostics";

  items.push({
    key: "errors",
    kind: "errors",
    group: "notebook",
    label: "@errors",
    chipLabel: "errors",
    detail: errorsDetail,
    mention: { kind: "errors" },
    errorCount: totalErrorSignal,
    hasError: totalErrorSignal > 0,
  });

  const seenVars = new Set<string>();
  for (const binding of source.liveBindings) {
    if (seenVars.has(binding.name)) continue;
    seenVars.add(binding.name);
    items.push({
      key: `variable:${binding.name}`,
      kind: "variable",
      group: "variables",
      label: `@${binding.name}`,
      chipLabel: binding.name,
      detail: binding.preview,
      mention: { kind: "variable", name: binding.name },
    });
  }
  for (const entry of source.graph.values()) {
    for (const name of entry.defines) {
      if (seenVars.has(name)) continue;
      seenVars.add(name);
      items.push({
        key: `variable:${name}`,
        kind: "variable",
        group: "variables",
        label: `@${name}`,
        chipLabel: name,
        detail: "defined in notebook",
        mention: { kind: "variable", name },
      });
    }
  }

  for (const nb of source.notebooks) {
    items.push({
      key: `file:${nb.path}`,
      kind: "file",
      group: "files",
      label: `@${nb.path}`,
      chipLabel: nb.path,
      detail: nb.path === source.currentPath ? "current notebook" : "notebook",
      mention: { kind: "file", path: nb.path },
    });
  }

  return items;
}

/** Ranks candidates by fuzzy score and groups them into visual categories with matching flat indices. */
export function rankAndGroupMentions(
  candidates: readonly MentionCandidate[],
  rawQuery: string,
  limit = DEFAULT_LIMIT,
): {
  readonly items: readonly MentionCandidate[];
  readonly groups: readonly MentionGroup[];
} {
  const query = rawQuery.trim();
  const buckets = new Map<
    MentionGroupKey,
    { readonly candidate: MentionCandidate; readonly score: number; readonly order: number }[]
  >();

  if (query === "") {
    let selected: readonly MentionCandidate[] = candidates;
    if (candidates.length > limit) {
      const errorsItem = candidates.find((c) => c.kind === "errors");
      const head = candidates.slice(0, limit);
      if (
        errorsItem !== undefined &&
        (errorsItem.errorCount ?? 0) > 0 &&
        !head.some((c) => c.key === errorsItem.key)
      ) {
        selected = [...candidates.slice(0, Math.max(0, limit - 1)), errorsItem];
      } else {
        selected = head;
      }
    }
    for (let i = 0; i < selected.length; i += 1) {
      const candidate = selected[i];
      if (candidate === undefined) continue;
      const list = buckets.get(candidate.group) ?? [];
      list.push({ candidate, score: 1, order: i });
      buckets.set(candidate.group, list);
    }
  } else {
    const scored: {
      readonly candidate: MentionCandidate;
      readonly score: number;
      readonly order: number;
    }[] = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (candidate === undefined) continue;
      const score = scoreMentionCandidate(candidate, query);
      if (score > 0) scored.push({ candidate, score, order: i });
    }
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    const limited = scored.slice(0, limit);
    for (const entry of limited) {
      const list = buckets.get(entry.candidate.group) ?? [];
      list.push(entry);
      buckets.set(entry.candidate.group, list);
    }
  }

  const orderedGroupKeys =
    query === ""
      ? GROUP_ORDER.filter((key) => buckets.has(key))
      : [...buckets.keys()].sort((a, b) => {
          const topA = buckets.get(a)?.[0]?.score ?? 0;
          const topB = buckets.get(b)?.[0]?.score ?? 0;
          if (topB !== topA) return topB - topA;
          return GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b);
        });

  const flatItems: MentionCandidate[] = [];
  const groups: MentionGroup[] = [];

  for (const key of orderedGroupKeys) {
    const entries = buckets.get(key);
    if (entries === undefined || entries.length === 0) continue;
    const groupEntries: MentionGroupEntry[] = [];
    for (const entry of entries) {
      const flatIndex = flatItems.length;
      flatItems.push(entry.candidate);
      groupEntries.push({ item: entry.candidate, flatIndex });
    }
    groups.push({
      key,
      label: GROUP_LABELS[key],
      items: groupEntries,
    });
  }

  return { items: flatItems, groups };
}
