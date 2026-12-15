// A cell's top-level names: a tolerant scan of the statements of its own parse, so a cell
// with a syntax error still provides what parsed. No binder and no dependency on the transform.
import ts from "typescript";

/** What a name is at run time: a value crosses the bridge, a type only types. A class is both. */
export type NameKind = "value" | "type" | "both";

type ExportClause = {
  readonly local: string;
  readonly exported: string;
  readonly typeOnly: boolean;
};

export type CellDeclarations = {
  /** Every top-level name the cell declares or binds by an import, with its kind. */
  readonly names: ReadonlyMap<string, NameKind>;
  /** The names the cell's own source exports (`export const a`, `export { a }`, `export { a as b }` as `b`), with the
   * kind of what they name: the bridge's exports (transform/src/exports.ts). */
  readonly exported: ReadonlyMap<string, NameKind>;
  /** Every name the cell's own export statements already export (an `as` target included), left out of the generated exports. */
  readonly exportNames: ReadonlySet<string>;
  /** Local names exported type-only (`export type { User }`) while also declaring a value, exported under an internal alias for same-realm cells. */
  readonly typeOnlyValueExports: ReadonlySet<string>;
  /** Every local `export { a, b as c }` / `export type { a }` clause for cross-cell export resolution. */
  readonly exportClauses: readonly ExportClause[];
  /** Single-signature generic function bridge signatures (`<T>(x: T): Promise<Awaited<T>>`), flattened to one line. */
  readonly genericSignatures: ReadonlyMap<string, string>;
  /** Each name's TypeScript element kind (`const`, `function`, `class`, …), for the completion rows of other cells. */
  readonly elementKinds: ReadonlyMap<string, string>;
};

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);

/** The names a binding pattern binds, destructured names included. */
function bindingNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) bindingNames(element.name, out);
  }
}

type Found = { readonly name: string; readonly kind: NameKind; readonly element: string };

function importNames(node: ts.ImportDeclaration): Found[] {
  const clause = node.importClause;
  if (!clause) return [];
  const typeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
  const kindOf = (specifierTypeOnly: boolean): NameKind =>
    typeOnly || specifierTypeOnly ? "type" : "both";
  const alias = (name: string, specifierTypeOnly = false): Found => ({
    name,
    kind: kindOf(specifierTypeOnly),
    element: "alias",
  });
  const bindings = clause.namedBindings;
  return [
    ...(clause.name ? [alias(clause.name.text)] : []),
    ...(bindings && ts.isNamespaceImport(bindings) ? [alias(bindings.name.text)] : []),
    ...(bindings && ts.isNamedImports(bindings)
      ? bindings.elements.map((element) => alias(element.name.text, element.isTypeOnly))
      : []),
  ];
}

function variableNames(statement: ts.VariableStatement): Found[] {
  const names: string[] = [];
  for (const declaration of statement.declarationList.declarations)
    bindingNames(declaration.name, names);
  const flags = statement.declarationList.flags;
  const element = flags & ts.NodeFlags.Const ? "const" : flags & ts.NodeFlags.Let ? "let" : "var";
  return names.map((name) => ({ name, kind: "value", element }));
}

/** Collects `var` bindings hoisted out of nested blocks/loops/conditionals (never crossing function/class/module scopes). */
function collectHoistedVars(node: ts.Node, out: Found[]): void {
  if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
  if (
    ts.isVariableDeclarationList(node) &&
    (node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using)) === 0
  ) {
    const names: string[] = [];
    for (const declaration of node.declarations) bindingNames(declaration.name, names);
    for (const name of names) out.push({ name, kind: "value", element: "var" });
    return;
  }
  ts.forEachChild(node, (child) => {
    collectHoistedVars(child, out);
  });
}

/** A named declaration statement's kind and element kind, by its syntax kind. */
const namedKinds: ReadonlyMap<ts.SyntaxKind, { kind: NameKind; element: string }> = new Map([
  [ts.SyntaxKind.FunctionDeclaration, { kind: "value", element: "function" }],
  [ts.SyntaxKind.ClassDeclaration, { kind: "both", element: "class" }],
  [ts.SyntaxKind.EnumDeclaration, { kind: "both", element: "enum" }],
  [ts.SyntaxKind.InterfaceDeclaration, { kind: "type", element: "interface" }],
  [ts.SyntaxKind.TypeAliasDeclaration, { kind: "type", element: "type" }],
  [ts.SyntaxKind.ImportEqualsDeclaration, { kind: "both", element: "alias" }],
]);

/** The name of a function, class, enum, interface, type alias or `import x =` statement. */
function statementName(statement: ts.Statement): string | undefined {
  const named =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement);
  return named ? statement.name?.text : undefined;
}

/** The names one top-level statement declares, including hoisted `var` inside nested blocks/loops. */
function declared(statement: ts.Statement): Found[] {
  if (ts.isVariableStatement(statement)) return variableNames(statement);
  if (ts.isImportDeclaration(statement)) return importNames(statement);
  const name = statementName(statement);
  const kinds = namedKinds.get(statement.kind);
  if (name && kinds) return [{ name, ...kinds }];
  const hoisted: Found[] = [];
  collectHoistedVars(statement, hoisted);
  return hoisted;
}

/** The local names an `export { a, b as c }` without a module specifier exports, and the names it exports them as. */
function exportClause(statement: ts.ExportDeclaration): ExportClause[] {
  const clause = statement.exportClause;
  if (statement.moduleSpecifier || !clause || !ts.isNamedExports(clause)) return [];
  return clause.elements.map((element) => {
    const local = element.propertyName ?? element.name;
    const text = (id: ts.ModuleExportName): string => id.text;
    return {
      local: text(local),
      exported: text(element.name),
      typeOnly: statement.isTypeOnly || element.isTypeOnly,
    };
  });
}

const oneLine = (text: string): string => text.replace(/\r?\n/gu, " ").trim();

/** Formats a single-signature generic function's async bridge signature (`<T>(x: T): Promise<Awaited<T>>`), or undefined. */
function formatGenericSignature(
  fn: ts.SignatureDeclarationBase,
  file: ts.SourceFile,
  source: string,
): string | undefined {
  if (!fn.typeParameters || fn.typeParameters.length === 0) return undefined;
  if (!fn.type || ts.isTypePredicateNode(fn.type)) return undefined;
  const typeParams = fn.typeParameters
    .map((tp) => oneLine(source.slice(tp.getStart(file), tp.end)))
    .join(", ");
  const params = fn.parameters.map((param, index) => {
    const dots = param.dotDotDotToken ? "..." : "";
    const paramName = ts.isIdentifier(param.name) ? param.name.text : `p${String(index)}`;
    const opt =
      paramName !== "this" && (param.questionToken !== undefined || param.initializer !== undefined)
        ? "?"
        : "";
    const typeText = param.type
      ? oneLine(source.slice(param.type.getStart(file), param.type.end))
      : "any";
    return `${dots}${paramName}${opt}: ${typeText}`;
  });
  const returnText = oneLine(source.slice(fn.type.getStart(file), fn.type.end));
  return `<${typeParams}>(${params.join(", ")}): Promise<Awaited<${returnText}>>`;
}

/** `export { z as default }` or `as "a b"` names nothing a client cell could write. */
export const isBridgeName = (name: string): boolean =>
  /^[A-Za-z_$][\w$]*$/u.test(name) && name !== "default";

const merge = (a: NameKind | undefined, b: NameKind): NameKind =>
  a === undefined || a === b ? b : "both";

/** A cell's top-level names, from `source` parsed alone as a TypeScript or TSX module. */
export function scanDeclarations(
  source: string,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
): CellDeclarations {
  const file = ts.createSourceFile(
    scriptKind === ts.ScriptKind.TSX ? "cell.tsx" : "cell.ts",
    source,
    ts.ScriptTarget.ESNext,
    false,
    scriptKind,
  );
  const names = new Map<string, NameKind>();
  const exported = new Map<string, NameKind>();
  const exportNames = new Set<string>();
  const typeOnlyValueExports = new Set<string>();
  const elementKinds = new Map<string, string>();
  const genericSignatures = new Map<string, string>();
  const functionCounts = new Map<string, number>();
  const exportClauses: ExportClause[] = [];

  for (const statement of file.statements) {
    const found = declared(statement);
    for (const { name, kind, element } of found) {
      names.set(name, merge(names.get(name), kind));
      if (!elementKinds.has(name)) elementKinds.set(name, element);
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      const fnName = statement.name.text;
      functionCounts.set(fnName, (functionCounts.get(fnName) ?? 0) + 1);
      const sig = formatGenericSignature(statement, file, source);
      if (sig !== undefined) genericSignatures.set(fnName, sig);
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          const sig = formatGenericSignature(decl.initializer, file, source);
          if (sig !== undefined) genericSignatures.set(decl.name.text, sig);
        }
      }
    }
    if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      for (const { name, kind } of found) {
        exported.set(name, kind);
        exportNames.add(name);
      }
    }
    if (ts.isExportDeclaration(statement)) exportClauses.push(...exportClause(statement));
  }
  for (const [fnName, count] of functionCounts) {
    if (count > 1) genericSignatures.delete(fnName);
  }
  for (const clause of exportClauses) {
    exportNames.add(clause.exported);
    const kind = names.get(clause.local);
    if (clause.typeOnly) {
      if (clause.local === clause.exported && (kind === "value" || kind === "both")) {
        typeOnlyValueExports.add(clause.local);
      }
      if (kind && isBridgeName(clause.exported)) exported.set(clause.exported, "type");
    } else if (kind && isBridgeName(clause.exported)) {
      exported.set(clause.exported, kind);
    }
  }
  return {
    names,
    exported,
    exportNames,
    typeOnlyValueExports,
    exportClauses,
    genericSignatures,
    elementKinds,
  };
}
