// analyze(): lightweight cell analysis using ts.createSourceFile() + lexical scope walk (no ts.Program/TypeChecker),
// with a shared LRU memo cache so edits and diagnostics never re-parse unchanged cells.
import type { CellAnalysis } from "@jsnb/core";
import ts from "typescript";

import { checkFileSyntax, compilerOptions, parseCellSource } from "./program.js";
import { createRewrite } from "./rewrite.js";
import { rewriteStatements } from "./statements.js";

type CacheEntry =
  | { readonly ok: true; readonly analysis: CellAnalysis }
  | { readonly ok: false; readonly error: unknown };

const cache = new Map<string, CacheEntry>();
const cacheLimit = 512;

function remember(source: string, entry: CacheEntry): void {
  if (cache.size >= cacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(source, entry);
}

/**
 * Parses and classifies one cell and returns its frozen analysis; throws the same errors as `transform` for the
 * same source (`InvalidSyntax`, `DefaultExport`, `UnsupportedSyntax`, `ReservedName`). Nothing is printed or mapped.
 */
export function analyze(source: string): CellAnalysis {
  const cached = cache.get(source);
  if (cached !== undefined) {
    if (cached.ok) return cached.analysis;
    throw cached.error;
  }
  try {
    const file = parseCellSource(source, "cell.ts");
    checkFileSyntax(file);
    let analysis: CellAnalysis | undefined;
    const record: ts.TransformerFactory<ts.SourceFile> = (context) => (sourceFile) => {
      const rewrite = createRewrite(sourceFile, context);
      rewriteStatements(rewrite);
      analysis = rewrite.recorder.freeze();
      return sourceFile;
    };
    ts.transform(file, [record], compilerOptions).dispose();
    if (!analysis) throw new Error("the rewrite did not run");
    remember(source, { ok: true, analysis });
    return analysis;
  } catch (error) {
    remember(source, { ok: false, error });
    throw error;
  }
}
