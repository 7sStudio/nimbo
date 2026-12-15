// analyze(): lightweight cell analysis using ts.createSourceFile() + lexical scope walk (no ts.Program/TypeChecker),
// with a shared LRU memo cache so edits and diagnostics never re-parse unchanged cells.
import type { CellAnalysis } from "@jsnb/core";
import ts from "typescript";

import { checkFileSyntax, compilerOptionsFor, parseCellSource } from "./program.js";
import { createRewrite } from "./rewrite.js";
import { rewriteStatements } from "./statements.js";

export type AnalyzeOptions = {
  readonly jsx?: boolean;
};

type CacheEntry =
  | { readonly ok: true; readonly analysis: CellAnalysis }
  | { readonly ok: false; readonly error: unknown };

const cache = new Map<string, CacheEntry>();
const cacheLimit = 512;

function remember(key: string, entry: CacheEntry): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= cacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
}

/**
 * Parses and classifies one cell and returns its frozen analysis; throws the same errors as `transform` for the
 * same source (`InvalidSyntax`, `DefaultExport`, `UnsupportedSyntax`, `ReservedName`). Nothing is printed or mapped.
 */
export function analyze(source: string, options: AnalyzeOptions = {}): CellAnalysis {
  const jsx = options.jsx === true;
  const key = jsx ? `tsx\0${source}` : source;
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    if (cached.ok) return cached.analysis;
    throw cached.error;
  }
  try {
    const file = parseCellSource(source, jsx ? "cell.tsx" : "cell.ts", jsx);
    checkFileSyntax(file);
    let analysis: CellAnalysis | undefined;
    const record: ts.TransformerFactory<ts.SourceFile> = (context) => (sourceFile) => {
      const rewrite = createRewrite(sourceFile, context);
      rewriteStatements(rewrite);
      analysis = rewrite.recorder.freeze();
      return sourceFile;
    };
    ts.transform(file, [record], compilerOptionsFor(jsx)).dispose();
    if (!analysis) throw new Error("the rewrite did not run");
    remember(key, { ok: true, analysis });
    return analysis;
  } catch (error) {
    remember(key, { ok: false, error });
    throw error;
  }
}
