// The TypeScript Program of one cell: the compiler options and a host that serves that single file.
import ts from "typescript";

import { InvalidSyntax } from "@jsnb/core";

export type CellProgram = {
  readonly program: ts.Program;
  readonly file: ts.SourceFile;
  /** What `program.emit` wrote, by output path (`/out/<name>.js`, `/out/<name>.js.map`). */
  readonly outputs: ReadonlyMap<string, string>;
};

/** The compiler options; `noEmitHelpers` because `helpers.ts` places the helpers inside the wrapper itself. */
const compilerOptions: ts.CompilerOptions = {
  noLib: true,
  noResolve: true,
  types: [],
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.ESNext,
  moduleDetection: ts.ModuleDetectionKind.Force,
  sourceMap: true,
  inlineSources: true,
  newLine: ts.NewLineKind.LineFeed,
  // A trailing `// comment` would be printed inside `return (expr)`; the map's sourcesContent keeps every comment.
  removeComments: true,
  noEmitHelpers: true,
  outDir: "/out",
};

export const compilerOptionsFor = (jsx: boolean): ts.CompilerOptions =>
  jsx ? { ...compilerOptions, jsx: ts.JsxEmit.ReactJSX } : compilerOptions;

/** Parses `source` as an ESNext TypeScript (or TSX) module without creating a ts.Program or TypeChecker. */
export function parseCellSource(source: string, name = "cell.ts", jsx = false): ts.SourceFile {
  return ts.createSourceFile(
    `/${name}`,
    source,
    {
      languageVersion: ts.ScriptTarget.ES2024,
      setExternalModuleIndicator: (sf) => {
        Reflect.set(sf, "externalModuleIndicator", sf);
      },
    },
    true,
    jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function isMessageChain(value: unknown): value is ts.DiagnosticMessageChain {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "messageText") === "string"
  );
}

function failSyntax(file: ts.SourceFile, node: ts.Node, detail: string): never {
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
  throw new InvalidSyntax({ line: line + 1, col: character + 1, detail });
}

function isAmbient(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false)
  );
}

function isIterationStatement(node: ts.Node): boolean {
  return (
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  );
}

function isControlBoundary(node: ts.Node): boolean {
  return ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node);
}

function hasEnclosingFunction(node: ts.Node): boolean {
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isClassStaticBlockDeclaration(current)) return false;
    if (ts.isFunctionLike(current)) return true;
    current = current.parent;
  }
  return false;
}

function hasValidBreakTarget(node: ts.BreakStatement): boolean {
  const targetLabel = node.label?.text;
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current) && !isControlBoundary(current)) {
    if (targetLabel !== undefined) {
      if (ts.isLabeledStatement(current) && current.label.text === targetLabel) return true;
    } else if (isIterationStatement(current) || ts.isSwitchStatement(current)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function hasValidContinueTarget(node: ts.ContinueStatement): boolean {
  const targetLabel = node.label?.text;
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current) && !isControlBoundary(current)) {
    if (targetLabel !== undefined) {
      if (
        ts.isLabeledStatement(current) &&
        current.label.text === targetLabel &&
        isIterationStatement(current.statement)
      ) {
        return true;
      }
    } else if (isIterationStatement(current)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/** Rejects JS/TS grammar errors that `parseDiagnostics` leaves to the checker (e.g. `const x;`, top-level `return`). */
function checkGrammar(file: ts.SourceFile): void {
  const visit = (node: ts.Node): void => {
    if (isAmbient(node)) return;
    if (ts.isVariableDeclaration(node) && node.initializer === undefined) {
      const list = node.parent;
      if (
        ts.isVariableDeclarationList(list) &&
        !ts.isForInStatement(list.parent) &&
        !ts.isForOfStatement(list.parent)
      ) {
        if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
          failSyntax(file, node.name, "A destructuring declaration must have an initializer.");
        }
        if ((list.flags & ts.NodeFlags.Const) !== 0) {
          failSyntax(file, node.name, "'const' declarations must be initialized.");
        }
      }
    } else if (ts.isReturnStatement(node) && !hasEnclosingFunction(node)) {
      failSyntax(file, node, "A 'return' statement can only be used within a function body.");
    } else if (ts.isBreakStatement(node) && !hasValidBreakTarget(node)) {
      failSyntax(
        file,
        node,
        "A 'break' statement can only be used within an enclosing iteration or switch statement.",
      );
    } else if (ts.isContinueStatement(node) && !hasValidContinueTarget(node)) {
      failSyntax(
        file,
        node,
        "A 'continue' statement can only be used within an enclosing iteration statement.",
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

/** Checks a parsed SourceFile's parseDiagnostics and grammar directly, throwing `InvalidSyntax` on the first error. */
export function checkFileSyntax(file: ts.SourceFile): void {
  const diagnostics: unknown = Reflect.get(file, "parseDiagnostics");
  if (Array.isArray(diagnostics) && diagnostics.length > 0) {
    const first: unknown = diagnostics[0];
    if (typeof first === "object" && first !== null) {
      const start: unknown = Reflect.get(first, "start");
      const messageText: unknown = Reflect.get(first, "messageText");
      const pos = typeof start === "number" ? start : 0;
      const { line, character } = file.getLineAndCharacterOfPosition(pos);
      const text =
        typeof messageText === "string" || isMessageChain(messageText) ? messageText : undefined;
      const detail = ts.flattenDiagnosticMessageText(text, "\n");
      throw new InvalidSyntax({ line: line + 1, col: character + 1, detail });
    }
  }
  checkGrammar(file);
}

/** The syntax check: the first syntactic or grammar diagnostic is an `InvalidSyntax`; nothing semantic is read. */
export function checkSyntax(program: ts.Program, file: ts.SourceFile): void {
  const [first] = program.getSyntacticDiagnostics(file);
  if (first) {
    const { line, character } = file.getLineAndCharacterOfPosition(first.start);
    const detail = ts.flattenDiagnosticMessageText(first.messageText, "\n");
    throw new InvalidSyntax({ line: line + 1, col: character + 1, detail });
  }
  checkGrammar(file);
}

/**
 * Parses `source` as the TypeScript file `/<name>` of a Program that knows nothing else (`noLib`, `noResolve`),
 * so the binder classifies every identifier and the checker has no library to consult.
 */
export function createCellProgram(source: string, name: string, jsx = false): CellProgram {
  const fileName = `/${jsx && name.endsWith(".ts") ? `${name.slice(0, -3)}.tsx` : name}`;
  const outputs = new Map<string, string>();
  let file: ts.SourceFile | undefined;
  const host: ts.CompilerHost = {
    // The Program passes the options derived from `moduleDetection: Force`, so top-level `await` parses as a module.
    getSourceFile: (requested, languageVersionOrOptions) => {
      if (requested !== fileName) return undefined;
      file ??= ts.createSourceFile(
        fileName,
        source,
        languageVersionOrOptions,
        true,
        jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      return file;
    },
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: (path, text) => {
      outputs.set(path, text);
    },
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (path) => path === fileName,
    readFile: () => undefined,
    directoryExists: () => true,
    getDirectories: () => [],
  };
  const program = ts.createProgram({
    rootNames: [fileName],
    options: compilerOptionsFor(jsx),
    host,
  });
  const parsed = program.getSourceFile(fileName);
  if (!parsed) throw new Error(`the Program did not load ${fileName}`);
  return { program, file: parsed, outputs };
}
