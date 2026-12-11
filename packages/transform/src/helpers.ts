// Moves the emit helpers the TypeScript transforms request (decorators, `using`) inside the wrapper, so a cell defines no global.
import ts from "typescript";

/** The printer's order: by priority, undefined last; dependencies were already requested before their dependents. */
function byPriority(a: ts.EmitHelper, b: ts.EmitHelper): number {
  if (a.priority === b.priority) return 0;
  if (a.priority === undefined) return 1;
  if (b.priority === undefined) return -1;
  return a.priority - b.priority;
}

/** The helper's source text; a helper text function wants unique names, and the cell's wrapper body has none to clash with. */
function textOf(helper: ts.EmitHelper): string {
  return typeof helper.text === "string" ? helper.text : helper.text((name) => name);
}

/** One statement per distinct file-level helper, printed verbatim (an identifier prints its text as is and maps to nothing). */
function helperStatements(file: ts.SourceFile, factory: ts.NodeFactory): ts.Statement[] {
  const seen = new Set<string>();
  const helpers = (ts.getEmitHelpers(file) ?? []).filter((helper) => {
    if (helper.scoped || seen.has(helper.name)) return false;
    seen.add(helper.name);
    return true;
  });
  return [...helpers]
    .sort(byPriority)
    .map((helper) =>
      factory.createExpressionStatement(factory.createIdentifier(textOf(helper).trim())),
    );
}

/** Rewrites a TypeScript-injected JSX runtime import into `const { ... } = await __scope.__import("...");`. */
function injectedImportStatement(
  statement: ts.ImportDeclaration,
  factory: ts.NodeFactory,
): ts.Statement | undefined {
  if (!ts.isStringLiteral(statement.moduleSpecifier)) return undefined;
  const bindings = statement.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) return undefined;
  const elements = bindings.elements.map((el) =>
    factory.createBindingElement(undefined, el.propertyName, el.name),
  );
  const call = factory.createAwaitExpression(
    factory.createCallExpression(
      factory.createPropertyAccessExpression(factory.createIdentifier("__scope"), "__import"),
      undefined,
      [factory.createStringLiteral(statement.moduleSpecifier.text)],
    ),
  );
  return factory.createVariableStatement(
    undefined,
    factory.createVariableDeclarationList(
      [
        factory.createVariableDeclaration(
          factory.createObjectBindingPattern(elements),
          undefined,
          undefined,
          call,
        ),
      ],
      ts.NodeFlags.Const,
    ),
  );
}

/** The wrapper's arrow function, when the file holds `(async (__scope) => { … });` as the rewrite leaves it. */
function wrapperOf(file: ts.SourceFile): ts.ArrowFunction | undefined {
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    const { expression } = statement;
    if (ts.isParenthesizedExpression(expression) && ts.isArrowFunction(expression.expression)) {
      return expression.expression;
    }
  }
  return undefined;
}

/**
 * An `after` transformer: moves both file-level TypeScript emit helpers (`noEmitHelpers`) and any JSX runtime imports
 * TypeScript injected at top level inside the async wrapper body right after `"use strict"`.
 */
export const moveHelpersInside: ts.TransformerFactory<ts.SourceFile> = (context) => (file) => {
  const { factory } = context;
  const arrow = wrapperOf(file);
  const helpers = helperStatements(file, factory);
  const jsxImports = file.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement)) return [];
    const converted = injectedImportStatement(statement, factory);
    return converted ? [converted] : [];
  });
  if (!arrow || (helpers.length === 0 && jsxImports.length === 0) || !ts.isBlock(arrow.body))
    return file;
  const [useStrict, ...rest] = arrow.body.statements;
  if (!useStrict) return file;
  const body = factory.updateBlock(arrow.body, [useStrict, ...jsxImports, ...helpers, ...rest]);
  const updated = factory.updateArrowFunction(
    arrow,
    arrow.modifiers,
    arrow.typeParameters,
    arrow.parameters,
    arrow.type,
    arrow.equalsGreaterThanToken,
    body,
  );
  const statement = factory.createExpressionStatement(
    factory.createParenthesizedExpression(updated),
  );
  return factory.updateSourceFile(file, [statement]);
};
