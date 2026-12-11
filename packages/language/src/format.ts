// Zero-dependency TypeScript/TSX code formatter backed by TypeScript's built-in LanguageService.
import ts from "typescript";

const virtualFile = "/nimbo-format.tsx";

/** Formats TypeScript/JavaScript/TSX source cleanly using TypeScript's AST formatter.
 * Leaves syntactically invalid source unchanged so half-typed code is never mangled. */
export function formatCode(source: string, tabSize = 2): string {
  if (source.trim() === "") return source;
  const text = source;
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [virtualFile],
    getScriptVersion: () => "1",
    getScriptSnapshot: (fileName) =>
      fileName === virtualFile ? ts.ScriptSnapshot.fromString(text) : undefined,
    getCurrentDirectory: () => "/",
    getCompilationSettings: () => ({
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    }),
    getDefaultLibFileName: () => "lib.d.ts",
    fileExists: (fileName) => fileName === virtualFile,
    readFile: (fileName) => (fileName === virtualFile ? text : undefined),
  };

  const service = ts.createLanguageService(host);
  try {
    if (service.getSyntacticDiagnostics(virtualFile).length > 0) return source;
    const edits = service.getFormattingEditsForDocument(virtualFile, {
      indentSize: tabSize,
      tabSize,
      convertTabsToSpaces: true,
      newLineCharacter: "\n",
      indentStyle: ts.IndentStyle.Smart,
      insertSpaceAfterCommaDelimiter: true,
      insertSpaceAfterSemicolonInForStatements: true,
      insertSpaceBeforeAndAfterBinaryOperators: true,
      insertSpaceAfterKeywordsInControlFlowStatements: true,
      insertSpaceAfterFunctionKeywordForAnonymousFunctions: false,
      insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: true,
      insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets: false,
      insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis: false,
      insertSpaceAfterOpeningAndBeforeClosingTemplateStringBraces: false,
      insertSpaceAfterTypeAssertion: false,
      placeOpenBraceOnNewLineForFunctions: false,
      placeOpenBraceOnNewLineForControlBlocks: false,
      semicolons: ts.SemicolonPreference.Ignore,
    });
    if (edits.length === 0) return source;
    let out = text;
    for (let i = edits.length - 1; i >= 0; i--) {
      const edit = edits[i];
      if (edit === undefined) continue;
      out =
        out.slice(0, edit.span.start) +
        edit.newText +
        out.slice(edit.span.start + edit.span.length);
    }
    return out.trimEnd();
  } finally {
    service.dispose();
  }
}
