// jsnb/no-flaky-timing: forbids blind Playwright sleeps (`page.waitForTimeout(...)`) and wall-clock
// upper-bound assertions (`expect(<wall-clock>).toBeLessThan[OrEqual](...)`) in test files.

const upperBoundMatchers = new Set(["toBeLessThan", "toBeLessThanOrEqual"]);
const wallClockNames = new Set([
  "elapsed",
  "elapsedms",
  "heldms",
  "durationms",
  "latencyms",
  "wallms",
  "wallclockms",
]);

/** Unwraps optional chaining and TypeScript assertion/non-null wrappers. */
const unwrap = (node) => {
  let current = node;
  while (current !== null && current !== undefined) {
    if (
      current.type === "ChainExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSSatisfiesExpression"
    ) {
      current = current.expression;
    } else {
      break;
    }
  }
  return current;
};

/** Static property name of a MemberExpression (`a.b` or `a["b"]`), or undefined. */
const propertyName = (node) => {
  if (node === null || node === undefined || node.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "Literal" && typeof node.property.value === "string")
    return node.property.value;
  return undefined;
};

/** Static key name of an ObjectExpression Property (`{ a: 1 }` or `{ "a": 1 }`), or undefined. */
const propertyKey = (prop) => {
  if (prop.type !== "Property") return undefined;
  if (!prop.computed && prop.key.type === "Identifier") return prop.key.name;
  if (prop.key.type === "Literal" && typeof prop.key.value === "string") return prop.key.value;
  return undefined;
};

const isIdentifier = (node, name) =>
  node !== null && node !== undefined && node.type === "Identifier" && node.name === name;

const isGlobalRoot = (node) =>
  node !== null &&
  node !== undefined &&
  node.type === "Identifier" &&
  (node.name === "globalThis" || node.name === "window" || node.name === "self");

const isPerformance = (raw) => {
  const node = unwrap(raw);
  if (isIdentifier(node, "performance")) return true;
  return (
    node !== null &&
    node !== undefined &&
    node.type === "MemberExpression" &&
    propertyName(node) === "performance" &&
    isGlobalRoot(unwrap(node.object))
  );
};

const isNowDate = (raw) => {
  const node = unwrap(raw);
  return (
    node !== null &&
    node !== undefined &&
    node.type === "NewExpression" &&
    isIdentifier(unwrap(node.callee), "Date") &&
    node.arguments.length === 0
  );
};

/** True when `call` reads the wall clock (`performance.now()`, `Date.now()`, `process.hrtime()`, `new Date().getTime()`). */
const isClockCall = (call) => {
  const callee = unwrap(call.callee);
  if (callee === null || callee === undefined || callee.type !== "MemberExpression") return false;
  const prop = propertyName(callee);
  const obj = unwrap(callee.object);
  if (prop === "now") {
    if (isPerformance(obj) || isIdentifier(obj, "Date")) return true;
    if (
      obj !== null &&
      obj !== undefined &&
      obj.type === "MemberExpression" &&
      propertyName(obj) === "Date" &&
      isGlobalRoot(unwrap(obj.object))
    )
      return true;
  }
  if (prop === "hrtime" && isIdentifier(obj, "process")) return true;
  if (
    prop === "bigint" &&
    obj !== null &&
    obj !== undefined &&
    obj.type === "MemberExpression" &&
    propertyName(obj) === "hrtime" &&
    isIdentifier(unwrap(obj.object), "process")
  )
    return true;
  if ((prop === "getTime" || prop === "valueOf") && isNowDate(obj)) return true;
  return false;
};

/** Pure wrappers (`Math.*`, `Number(...)`, `Promise.resolve(...)`) preserve wall-clock taint; arbitrary calls do not. */
const isPassthroughWrapper = (call) => {
  const callee = unwrap(call.callee);
  if (isIdentifier(callee, "Number")) return true;
  if (callee === null || callee === undefined || callee.type !== "MemberExpression") return false;
  if (isIdentifier(unwrap(callee.object), "Math")) return true;
  return isIdentifier(unwrap(callee.object), "Promise") && propertyName(callee) === "resolve";
};

const findVariable = (scope, name) => {
  for (let current = scope; current !== null; current = current.upper) {
    const found = current.set.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** Finds the initializer value for `key` inside an `ObjectExpression`, or undefined. */
const objectPropertyValue = (objExpr, key) => {
  for (const prop of objExpr.properties) {
    if (propertyKey(prop) === key) return prop.value;
  }
  return undefined;
};

/** True when `raw` references a wall-clock read directly, by duration identifier name, or via scope-tracked bindings. */
const referencesWallClock = (raw, scope, visitedVars) => {
  const node = unwrap(raw);
  if (node === null || node === undefined) return false;

  switch (node.type) {
    case "CallExpression":
      if (isClockCall(node)) return true;
      if (isPassthroughWrapper(node))
        return node.arguments.some((arg) => referencesWallClock(arg, scope, visitedVars));
      return false;

    case "UnaryExpression":
      if (node.operator === "+" && isNowDate(node.argument)) return true;
      return referencesWallClock(node.argument, scope, visitedVars);

    case "BinaryExpression":
    case "LogicalExpression":
      return (
        referencesWallClock(node.left, scope, visitedVars) ||
        referencesWallClock(node.right, scope, visitedVars)
      );

    case "ConditionalExpression":
      return (
        referencesWallClock(node.consequent, scope, visitedVars) ||
        referencesWallClock(node.alternate, scope, visitedVars)
      );

    case "AwaitExpression":
      return referencesWallClock(node.argument, scope, visitedVars);

    case "SequenceExpression": {
      const last = node.expressions.at(-1);
      return last !== undefined && referencesWallClock(last, scope, visitedVars);
    }

    case "MemberExpression": {
      const prop = propertyName(node);
      if (prop !== undefined && wallClockNames.has(prop.toLowerCase())) return true;
      const obj = unwrap(node.object);
      if (prop !== undefined && obj !== null && obj !== undefined && obj.type === "Identifier") {
        const variable = findVariable(scope, obj.name);
        if (variable !== undefined && !visitedVars.has(variable)) {
          visitedVars.add(variable);
          for (const def of variable.defs) {
            if (def.type === "Variable" && def.node.init !== null) {
              const init = unwrap(def.node.init);
              if (init !== null && init !== undefined && init.type === "ObjectExpression") {
                const value = objectPropertyValue(init, prop);
                if (
                  value !== undefined &&
                  referencesWallClock(value, variable.scope, visitedVars)
                ) {
                  return true;
                }
              }
            }
          }
        }
      }
      return false;
    }

    case "Identifier": {
      if (wallClockNames.has(node.name.toLowerCase())) return true;
      const variable = findVariable(scope, node.name);
      if (variable === undefined || visitedVars.has(variable)) return false;
      visitedVars.add(variable);
      for (const def of variable.defs) {
        if (def.type === "Variable" && def.node.init !== null) {
          if (def.node.id.type === "Identifier") {
            if (referencesWallClock(def.node.init, variable.scope, visitedVars)) return true;
          } else if (def.node.id.type === "ObjectPattern") {
            const init = unwrap(def.node.init);
            if (init !== null && init !== undefined && init.type === "ObjectExpression") {
              const value = objectPropertyValue(init, node.name);
              if (value !== undefined && referencesWallClock(value, variable.scope, visitedVars))
                return true;
            }
          }
        }
      }
      for (const ref of variable.references) {
        if (ref.isWrite() && ref.writeExpr !== null && ref.writeExpr !== undefined) {
          if (referencesWallClock(ref.writeExpr, ref.from, visitedVars)) return true;
        }
      }
      return false;
    }

    default:
      return false;
  }
};

/** Extracts the tested expression from `expect(expr)[.resolves].toBeLessThan[OrEqual](...)`, or undefined. */
const expectedArgument = (call) => {
  const callee = unwrap(call.callee);
  if (callee === null || callee === undefined || callee.type !== "MemberExpression")
    return undefined;
  const matcher = propertyName(callee);
  if (matcher === undefined || !upperBoundMatchers.has(matcher)) return undefined;

  let target = unwrap(callee.object);
  if (target !== null && target !== undefined && target.type === "MemberExpression") {
    // `.not.toBeLessThan(...)` is a lower-bound check; only unwrap `.resolves`.
    if (propertyName(target) !== "resolves") return undefined;
    target = unwrap(target.object);
  }
  if (target === null || target === undefined || target.type !== "CallExpression") return undefined;

  const expectCallee = unwrap(target.callee);
  const isExpect =
    isIdentifier(expectCallee, "expect") ||
    (expectCallee !== null &&
      expectCallee !== undefined &&
      expectCallee.type === "MemberExpression" &&
      isIdentifier(unwrap(expectCallee.object), "expect") &&
      propertyName(expectCallee) === "soft");
  if (!isExpect) return undefined;
  return target.arguments[0];
};

const isWaitForTimeout = (call) => {
  const callee = unwrap(call.callee);
  return callee !== null && callee !== undefined && propertyName(callee) === "waitForTimeout";
};

export const noFlakyTiming = {
  meta: {
    type: "problem",
    docs: {
      description:
        "disallow blind Playwright waitForTimeout() calls and wall-clock upper-bound assertions in tests",
    },
    schema: [],
    messages: {
      waitForTimeout:
        "Avoid waitForTimeout(): wait for an observable state change with expect().toBeVisible() or expect.poll() instead. If an unavoidable pause is required, disable this rule inline with a reason.",
      wallClockBound:
        "Avoid wall-clock upper-bound assertions in tests: CI load jitter makes them flaky. Assert deterministic state, counts, or timeouts instead (or disable inline with a reason if truly unavoidable).",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isWaitForTimeout(node)) {
          context.report({ node, messageId: "waitForTimeout" });
          return;
        }
        const arg = expectedArgument(node);
        if (arg === undefined) return;
        const scope = context.sourceCode.getScope(node);
        if (referencesWallClock(arg, scope, new Set())) {
          context.report({ node, messageId: "wallClockBound" });
        }
      },
    };
  },
};
