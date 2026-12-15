// `export { a, b as c }` → `__scope.__export(...)` calls; `export … from` and `export *` are rejected.
import { UnsupportedSyntax } from "@jsnb/core";
import ts from "typescript";

import type { Rewrite } from "./rewrite.js";
import { exportStatement } from "./rewrite.js";

/** Names declared as type-only bindings (`type`, `interface`, `import type`) at the top level of `file`. */
function localTypeOnlyNames(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      names.add(statement.name.text);
      continue;
    }
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const clause = statement.importClause;
    const clauseTypeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
    if (clauseTypeOnly && clause.name) names.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (clauseTypeOnly) names.add(bindings.name.text);
    } else {
      for (const element of bindings.elements) {
        if (clauseTypeOnly || element.isTypeOnly) names.add(element.name.text);
      }
    }
  }
  return names;
}

function isPureTypeExport(
  element: ts.ExportSpecifier,
  typeNames: ReadonlySet<string>,
  rewrite: Rewrite,
): boolean {
  if (element.isTypeOnly) return true;
  const localNode = element.propertyName ?? element.name;
  return (
    ts.isIdentifier(localNode) &&
    typeNames.has(localNode.text) &&
    rewrite.classify(localNode) !== "top"
  );
}

/** True when `clause` has at least one runtime value export (ignoring pure `type`/`interface` specifiers). */
export function hasRuntimeExport(clause: ts.NamedExports, rewrite: Rewrite): boolean {
  const typeNames = localTypeOnlyNames(rewrite.file);
  return clause.elements.some((element) => !isPureTypeExport(element, typeNames, rewrite));
}

/** `export { a, b as c }` → `__scope.__export("a"); __scope.__export("c", "b");`; `export type { … }` vanishes. */
export function convertExport(declaration: ts.ExportDeclaration, rewrite: Rewrite): ts.Statement[] {
  if (declaration.isTypeOnly) return [];
  const clause = declaration.exportClause;
  if (!clause || !ts.isNamedExports(clause)) {
    throw new UnsupportedSyntax({ construct: "export *", ...rewrite.at(declaration) });
  }
  if (declaration.moduleSpecifier) {
    throw new UnsupportedSyntax({ construct: "export from", ...rewrite.at(declaration) });
  }
  const typeNames = localTypeOnlyNames(rewrite.file);
  const out: ts.Statement[] = [];
  for (const element of clause.elements) {
    if (isPureTypeExport(element, typeNames, rewrite)) continue;
    const localNode = element.propertyName ?? element.name;
    if (ts.isIdentifier(localNode) && rewrite.classify(localNode) === "free") {
      rewrite.recorder.use(localNode.text);
    }
    const exported = element.name.text;
    const local = element.propertyName?.text;
    out.push(exportStatement(rewrite, exported, local === exported ? undefined : local, element));
  }
  return out;
}
