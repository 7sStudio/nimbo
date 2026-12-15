// TypeScript's diagnostics of a cell file, filtered for notebook semantics: cells are
// almost modules, and what the generated lines cause, or what the scope allows, is not the user's mistake.
import type { Diagnostic } from "@jsnb/core";
import { MissingPackage } from "@jsnb/core";
import { dirname } from "node:path";

import ts from "typescript";

import type { VirtualCell } from "./virtual.js";
import { rangeOf } from "./virtual.js";
import type { Realm } from "./visibility.js";

export type DiagnosticContext = {
  readonly cell: VirtualCell;
  /** The parsed virtual source file, for distinguishing top-level cell references from nested-scope TDZ bugs. */
  readonly file: ts.SourceFile | undefined;
  /** The cell's own top-level names. */
  readonly own: ReadonlySet<string>;
  /** Names another cell of the realm declares. */
  readonly sameRealm: ReadonlySet<string>;
  /** Names a cell of the other realm declares. */
  readonly otherRealm: ReadonlySet<string>;
};

const cannotFindName = new Set([2304, 2552]);
const assignToImport = 2632;
const usedBeforeDeclaration = new Set([2448, 2449, 2450, 2454]);
const missingDomGlobal = new Set([2584]);
const missingNodeGlobal = new Set([2580, 2591]);
const cannotFindModule = 2307;

let domNames: ReadonlySet<string> | undefined;

/** The globals lib.dom declares (`window`, `localStorage`, `alert`, …), scanned lightly without full AST parsing. */
function domGlobals(): ReadonlySet<string> {
  if (domNames) return domNames;
  const path = `${dirname(ts.getDefaultLibFilePath({}))}/lib.dom.d.ts`;
  const source = ts.sys.readFile(path) ?? "";
  const names = new Set<string>();
  const decl = /^declare\s+(?:var|let|const|function)\s+([A-Za-z_$][\w$]*)\b/gmu;
  for (const match of source.matchAll(decl)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  domNames = names;
  return domNames;
}

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

const isBare = (specifier: string): boolean =>
  !/^(\.{1,2}(\/|$)|\/|[a-z][a-z0-9+.-]*:\/\/)/iu.test(specifier);

/** A name the other realm declares: the bridge's NotExported wording, or its mirror. */
function crossRealm(realm: Realm, name: string): string {
  return realm === "client"
    ? `${name} is defined in a server cell but not exported. Add export in that cell to use it here.`
    : `${name} is defined in a client cell. Nothing crosses from the page to the server.`;
}

/** A global of the other realm's libraries. */
function wrongRealmGlobal(realm: Realm, code: number, name: string): string | undefined {
  const dom = missingDomGlobal.has(code) || (code === 2304 && domGlobals().has(name));
  if (dom && realm === "server") return `${name} exists in client cells only.`;
  if (missingNodeGlobal.has(code) && realm === "client")
    return `${name} exists in server cells only.`;
  return undefined;
}

/** A module that cannot be found: a package to install, or a Node module in a client cell. */
function missingModule(realm: Realm, literal: string): string | undefined {
  const specifier = literal.replace(/^["'`]|["'`]$/gu, "");
  if (specifier.startsWith("node:"))
    return realm === "client" ? `${specifier} exists in server cells only.` : undefined;
  if (!isBare(specifier)) return undefined;
  const message = new MissingPackage({ names: [packageName(specifier)] }).message;
  return `${message}, or add it in the Packages panel.`;
}

/** The message a notebook user should read instead of TypeScript's, or undefined to keep TypeScript's. */
function replaced(context: DiagnosticContext, code: number, text: string): string | undefined {
  const realm = context.cell.realm;
  if (cannotFindName.has(code) && context.otherRealm.has(text)) return crossRealm(realm, text);
  if (code === cannotFindModule) return missingModule(realm, text);
  // a `node:` import with no Node types comes as a missing Node name, its specifier still quoted
  if (missingNodeGlobal.has(code) && /^["'`]/u.test(text)) return missingModule(realm, text);
  return wrongRealmGlobal(realm, code, text);
}

function bindingContains(pattern: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(pattern)) return pattern.text === name;
  return pattern.elements.some(
    (element) => ts.isBindingElement(element) && bindingContains(element.name, name),
  );
}

function identifierAt(file: ts.SourceFile, offset: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (offset < node.getStart(file) || offset >= node.end) return;
    found = node;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function blockDeclaresLexical(block: ts.Node, name: string): boolean {
  const statements = ts.isBlock(block)
    ? block.statements
    : ts.isCaseClause(block) || ts.isDefaultClause(block)
      ? block.statements
      : undefined;
  if (!statements) return false;
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      const flags = statement.declarationList.flags;
      if ((flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using)) === 0) continue;
      for (const decl of statement.declarationList.declarations) {
        if (bindingContains(decl.name, name)) return true;
      }
    } else if (ts.isClassDeclaration(statement) && statement.name?.text === name) {
      return true;
    }
  }
  return false;
}

/** True when `offset` is a top-level cell reference (not inside a nested function or lexical block declaring `name`). */
function isTopLevelReference(
  file: ts.SourceFile | undefined,
  offset: number,
  name: string,
): boolean {
  if (!file) return false;
  const node = identifierAt(file, offset);
  if (!node) return false;
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return false;
    if (blockDeclaresLexical(current, name)) return false;
    current = current.parent;
  }
  return true;
}

/** True for a diagnostic the scope's semantics make wrong. */
function dropped(context: DiagnosticContext, code: number, text: string, start: number): boolean {
  if (code === assignToImport) {
    const kind = context.cell.importedKinds.get(text);
    return !context.own.has(text) && (kind === "let" || kind === "var");
  }
  if (usedBeforeDeclaration.has(code)) {
    return context.sameRealm.has(text) && isTopLevelReference(context.file, start, text);
  }
  return false;
}

const severityOf = (category: ts.DiagnosticCategory): Diagnostic["severity"] | undefined =>
  category === ts.DiagnosticCategory.Error
    ? "error"
    : category === ts.DiagnosticCategory.Warning
      ? "warning"
      : undefined;

/** One TypeScript diagnostic as the cell's, or undefined when it is dropped. */
function mapped(context: DiagnosticContext, diagnostic: ts.Diagnostic): Diagnostic | undefined {
  const { cell } = context;
  const severity = severityOf(diagnostic.category);
  const start = diagnostic.start;
  if (!severity || start === undefined || start < cell.start) return undefined;
  const sourceEnd = cell.start + cell.source.length;
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  const base = { severity, code: diagnostic.code, source: "ts" } as const;
  const length = diagnostic.length ?? 0;
  const text = cell.text.slice(start, start + length);
  if (dropped(context, diagnostic.code, text, start)) return undefined;
  const end = Math.min(start + length, sourceEnd);
  return {
    ...base,
    range: rangeOf(cell, start - cell.start, end - cell.start),
    message: replaced(context, diagnostic.code, text) ?? message,
  };
}

/** The cell's diagnostics from TypeScript's syntactic and semantic ones for its virtual file. */
export function cellDiagnostics(
  context: DiagnosticContext,
  syntactic: readonly ts.Diagnostic[],
  semantic: readonly ts.Diagnostic[],
): Diagnostic[] {
  const all = [...syntactic, ...semantic].map((d) => mapped(context, d));
  const seen = new Set<string>();
  return all.filter((d): d is Diagnostic => {
    if (!d) return false;
    const { line, character } = d.range.start;
    const id = `${String(line)}:${String(character)}:${String(d.code)}:${d.message}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
