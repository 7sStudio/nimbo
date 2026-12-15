// Classifies an identifier reference through a lightweight lexical scope-chain walk over the AST:
// free, declared at top level, or local to a nested scope — no ts.Program or ts.TypeChecker needed.
import ts from "typescript";

import { scopeContainerOf } from "./containers.js";

/**
 * `free`: no declaration in the cell (a global, another cell's name, or nothing); `top`: declared at the cell's
 * top level; `local`: declared below it (a parameter, a local, a loop variable, a catch binding, a member).
 * `free` and `top` references become `__scope.<name>`; only `free` reads are `uses`.
 */
export type Classification = "free" | "top" | "local";

export type Classify = (id: ts.Identifier) => Classification;

/** `undefined` is immutable and `arguments` is per function: their symbols have no declarations but are never scoped. */
const neverScoped = new Set(["undefined", "arguments"]);

function addBinding(
  scopes: Map<ts.Node, Set<string>>,
  container: ts.Node | undefined,
  name: string,
): void {
  if (!container) return;
  let set = scopes.get(container);
  if (!set) {
    set = new Set();
    scopes.set(container, set);
  }
  set.add(name);
}

function collectPattern(
  pattern: ts.BindingName,
  scopes: Map<ts.Node, Set<string>>,
  container: ts.Node | undefined,
): void {
  if (ts.isIdentifier(pattern)) {
    addBinding(scopes, container, pattern.text);
    return;
  }
  for (const element of pattern.elements) {
    if (ts.isOmittedExpression(element)) continue;
    collectPattern(element.name, scopes, container);
  }
}

function hasDeclareModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false)
  );
}

/** Walks `file` once to map each lexical scope container to the value names bound in it. */
function collectScopes(file: ts.SourceFile): {
  readonly scopes: Map<ts.Node, Set<string>>;
  readonly classSelf: Map<ts.ClassLikeDeclaration, string>;
} {
  const scopes = new Map<ts.Node, Set<string>>();
  const classSelf = new Map<ts.ClassLikeDeclaration, string>();

  const visit = (node: ts.Node): void => {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ((ts.isVariableStatement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)) &&
        hasDeclareModifier(node))
    ) {
      return;
    }

    if (ts.isVariableDeclaration(node)) {
      collectPattern(node.name, scopes, scopeContainerOf(node));
    } else if (ts.isParameter(node)) {
      collectPattern(node.name, scopes, node.parent);
    } else if (ts.isFunctionDeclaration(node)) {
      if (node.name) addBinding(scopes, scopeContainerOf(node), node.name.text);
    } else if (ts.isFunctionExpression(node)) {
      if (node.name) addBinding(scopes, node, node.name.text);
    } else if (ts.isClassDeclaration(node)) {
      if (node.name) {
        addBinding(scopes, scopeContainerOf(node), node.name.text);
        classSelf.set(node, node.name.text);
      }
    } else if (ts.isClassExpression(node)) {
      if (node.name) classSelf.set(node, node.name.text);
    } else if (ts.isImportClause(node)) {
      if (node.phaseModifier !== ts.SyntaxKind.TypeKeyword && node.name)
        addBinding(scopes, file, node.name.text);
    } else if (ts.isNamespaceImport(node)) {
      if (node.parent.phaseModifier !== ts.SyntaxKind.TypeKeyword)
        addBinding(scopes, file, node.name.text);
    } else if (ts.isImportSpecifier(node)) {
      if (!node.isTypeOnly && node.parent.parent.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
        addBinding(scopes, file, node.name.text);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (!node.isTypeOnly) addBinding(scopes, file, node.name.text);
    } else if (ts.isEnumDeclaration(node)) {
      addBinding(scopes, scopeContainerOf(node), node.name.text);
    } else if (ts.isModuleDeclaration(node)) {
      if (ts.isIdentifier(node.name)) addBinding(scopes, scopeContainerOf(node), node.name.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(file);
  return { scopes, classSelf };
}

/** Builds the lexical classifier of one cell in O(AST size), without ts.Program or ts.TypeChecker. */
export function createClassify(file: ts.SourceFile): Classify {
  const { scopes, classSelf } = collectScopes(file);

  return (id) => {
    const name = id.text;
    if (neverScoped.has(name)) return "local";
    let prev: ts.Node = id;
    let node: ts.Node = id.parent;
    for (;;) {
      if (
        (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
        classSelf.get(node) === name &&
        !ts.isHeritageClause(prev) &&
        !ts.isDecorator(prev)
      ) {
        return "local";
      }
      if (scopes.get(node)?.has(name) === true) {
        return node === file ? "top" : "local";
      }
      if (node === file) return "free";
      prev = node;
      node = node.parent;
    }
  };
}
