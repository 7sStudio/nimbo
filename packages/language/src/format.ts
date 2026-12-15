// Zero-dependency TypeScript/TSX code formatter backed by a reused singleton TypeScript LanguageService.
import ts from "typescript";

const virtualFile = "/nimbo-format.tsx";

let currentText = "";
let currentVersion = 0;
let formatService: ts.LanguageService | undefined;

function getFormatService(): ts.LanguageService {
  if (formatService !== undefined) return formatService;
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [virtualFile],
    getScriptVersion: () => String(currentVersion),
    getScriptSnapshot: (fileName) =>
      fileName === virtualFile ? ts.ScriptSnapshot.fromString(currentText) : undefined,
    getCurrentDirectory: () => "/",
    getCompilationSettings: () => ({
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
    }),
    getDefaultLibFileName: () => "lib.d.ts",
    fileExists: (fileName) => fileName === virtualFile,
    readFile: (fileName) => (fileName === virtualFile ? currentText : undefined),
  };
  formatService = ts.createLanguageService(host);
  return formatService;
}

/** Formats TypeScript/JavaScript/TSX source cleanly using TypeScript's AST formatter.
 * Leaves syntactically invalid source unchanged so half-typed code is never mangled. */
export function formatCode(source: string, tabSize = 2): string {
  if (source.trim() === "") return source;
  currentText = source;
  currentVersion += 1;
  const service = getFormatService();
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
  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i];
    if (edit === undefined) continue;
    out =
      out.slice(0, edit.span.start) + edit.newText + out.slice(edit.span.start + edit.span.length);
  }
  return out.trimEnd();
}
