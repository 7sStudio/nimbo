import type { Binding, Diagnostic } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { cellOf } from "../fixtures/panels.js";
import type { GraphEntry } from "../store/mirror.js";
import {
  buildMentionCandidates,
  extractMentionToken,
  fuzzyMatchScore,
  rankAndGroupMentions,
  scoreMentionCandidate,
} from "./useMentionPicker.js";

const sampleCells = [
  cellOf("c_111111", "// compute revenue\nconst raw = loadPrices();\nexport const revenue = raw;", {
    type: "server",
    meta: { title: "Load prices" },
  }),
  cellOf("c_222222", "export const chartData = prices.map(x => x * 2);", {
    type: "client",
    status: "error",
  }),
  cellOf("c_333333", "# Quarterly Summary\nOverview of metrics", {
    type: "markdown",
  }),
];

const sampleGraph = new Map<string, GraphEntry>([
  ["c_111111", { defines: ["raw", "revenue"], uses: [], exports: ["revenue"], dependsOn: [] }],
  ["c_222222", { defines: ["chartData"], uses: ["prices"], exports: ["chartData"], dependsOn: [] }],
]);

const sampleDiagnostics = new Map<string, readonly Diagnostic[]>([
  [
    "c_222222",
    [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: 0, character: 6 },
        },
        severity: "error",
        code: 2304,
        message: "Cannot find name 'prices'.",
        source: "ts",
      },
    ],
  ],
]);

const sampleBindings: readonly Binding[] = [
  {
    name: "prices",
    kind: "const",
    preview: "[10, 20, 30]",
    definedBy: "c_111111",
    exported: true,
  },
];

describe("extractMentionToken", () => {
  it("extracts @query at start of draft or after whitespace and ignores email-like tokens", () => {
    expect(extractMentionToken("@cel", 4)).toEqual({ start: 0, end: 4, query: "cel" });
    expect(extractMentionToken("Check @cell-2 please", 13)).toEqual({
      start: 6,
      end: 13,
      query: "cell-2",
    });
    expect(extractMentionToken("foo@bar", 7)).toBeNull();
    expect(extractMentionToken("Check @", 7)).toEqual({ start: 6, end: 7, query: "" });
  });
});

describe("fuzzyMatchScore", () => {
  it("ranks exact > prefix > word boundary > substring > fuzzy subsequence", () => {
    const exact = fuzzyMatchScore("prices", "prices");
    const prefix = fuzzyMatchScore("prices", "pricesChart");
    const boundary = fuzzyMatchScore("prices", "loadPrices");
    const substring = fuzzyMatchScore("prices", "unpricesx");
    const subseq = fuzzyMatchScore("lp", "loadPrices");
    const miss = fuzzyMatchScore("xyz", "loadPrices");

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(boundary);
    expect(boundary).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(subseq);
    expect(subseq).toBeGreaterThan(0);
    expect(miss).toBe(0);
  });
});

describe("buildMentionCandidates and rankAndGroupMentions", () => {
  it("builds grouped candidates using cellDisplayMeta with line counts, titles, and error counts", () => {
    const candidates = buildMentionCandidates({
      cells: sampleCells,
      names: new Map([["c_111111", "Load prices"]]),
      diagnostics: sampleDiagnostics,
      graph: sampleGraph,
      liveBindings: sampleBindings,
      notebooks: [{ path: "report.nimbo.ts" }, { path: "helper.nimbo.ts" }],
      currentPath: "report.nimbo.ts",
    });

    const { groups, items } = rankAndGroupMentions(candidates, "");
    expect(groups.map((g) => g.label)).toEqual(["Cells", "Notebook", "Variables", "Files"]);

    // Flat indices match exact visual render order across all groups.
    const flatIndices = groups.flatMap((g) => g.items.map((e) => e.flatIndex));
    expect(flatIndices).toEqual(items.map((_, idx) => idx));

    const cell1 = candidates.find((c) => c.key === "cell:c_111111");
    expect(cell1?.cellMeta).toMatchObject({
      tag: "@cell-1",
      label: "Cell 1",
      title: "Load prices",
      lines: 3,
      hasError: false,
    });

    const cell2 = candidates.find((c) => c.key === "cell:c_222222");
    expect(cell2?.cellMeta).toMatchObject({
      tag: "@cell-2",
      hasError: true,
      type: "client",
    });

    const errors = candidates.find((c) => c.kind === "errors");
    expect(errors?.errorCount).toBe(1);
    expect(errors?.hasError).toBe(true);
    expect(errors?.detail).toContain("1 failing cell");
  });

  it("ranks cell exact/prefix > title/heading > export/symbol > first-line/ID", () => {
    const cells = [
      cellOf("c_first1", "const delta = 1; // mentions alpha"),
      cellOf("c_sym002", "export const alpha = 42;"),
      cellOf("c_title3", "const z = 1;", { meta: { title: "alpha pipeline" } }),
    ];
    const graph = new Map<string, GraphEntry>([
      ["c_sym002", { defines: ["alpha"], uses: [], exports: ["alpha"], dependsOn: [] }],
    ]);
    const candidates = buildMentionCandidates({
      cells,
      names: new Map(),
      diagnostics: new Map(),
      graph,
      liveBindings: [],
      notebooks: [],
    });

    const titleCandidate = candidates.find((c) => c.key === "cell:c_title3");
    const symCandidate = candidates.find((c) => c.key === "cell:c_sym002");
    const firstLineCandidate = candidates.find((c) => c.key === "cell:c_first1");
    expect(titleCandidate).toBeDefined();
    expect(symCandidate).toBeDefined();
    expect(firstLineCandidate).toBeDefined();
    if (!titleCandidate || !symCandidate || !firstLineCandidate) return;

    // Title > Export/symbol > First-line
    expect(scoreMentionCandidate(titleCandidate, "alpha")).toBeGreaterThan(
      scoreMentionCandidate(symCandidate, "alpha"),
    );
    expect(scoreMentionCandidate(symCandidate, "alpha")).toBeGreaterThan(
      scoreMentionCandidate(firstLineCandidate, "alpha"),
    );

    // Exact cell-2 beats title match for "cell-2"
    const exactCell = scoreMentionCandidate(symCandidate, "cell-2");
    const titleAlpha = scoreMentionCandidate(titleCandidate, "alpha");
    expect(exactCell).toBeGreaterThan(titleAlpha);

    // Cell ID match still finds the cell in tier 5
    expect(scoreMentionCandidate(firstLineCandidate, "c_first1")).toBeGreaterThan(0);
  });

  it("surfaces @errors as top result when searching @err and supports fuzzy subsequence matching", () => {
    const candidates = buildMentionCandidates({
      cells: sampleCells,
      names: new Map([["c_111111", "Load prices"]]),
      diagnostics: sampleDiagnostics,
      graph: sampleGraph,
      liveBindings: sampleBindings,
      notebooks: [{ path: "report.nimbo.ts" }],
    });

    const errResult = rankAndGroupMentions(candidates, "err");
    expect(errResult.items[0]?.kind).toBe("errors");
    expect(errResult.groups[0]?.key).toBe("notebook");

    // Fuzzy subsequence "qs" matches "# Quarterly Summary" in Cell 3
    const fuzzyResult = rankAndGroupMentions(candidates, "qs");
    expect(fuzzyResult.items.some((i) => i.key === "cell:c_333333")).toBe(true);
  });
});
