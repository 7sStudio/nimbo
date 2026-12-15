// Tests the hardened, worker-backed JavaScript expression TransformEngine (`createJsExprEngine`),
// including timeout recovery, AbortSignal cancellation, input immutability, sandbox escape blocking,
// and direct Node/Web worker server unit checks.
import { afterAll, describe, expect, it } from "vitest";

import { createJsExprEngine } from "./engine.ts";
import { createJsNodeServer } from "./serve-node.ts";
import { createJsWebServer, stripWorkerGlobals } from "./serve-web.ts";
import { scanJsExpression } from "./validate.ts";

describe("createJsExprEngine (Node worker)", () => {
  const engine = createJsExprEngine();
  afterAll(() => engine.dispose());

  it("evaluates array filter/map expressions over $", async () => {
    const data = [
      { id: 1, amount: 50, paid: true },
      { id: 2, amount: 200, paid: true },
      { id: 3, amount: 300, paid: false },
    ];
    const compiled = engine.compile("$.filter(r => r.paid && r.amount > 100).map(r => r.id)");
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const result = await compiled.value.transform(data);
    expect(result).toEqual({ ok: true, value: { value: [2], count: 1 } });
  });

  it("handles undefined, primitives, trailing comments, regexes, and template literals", async () => {
    const undef = engine.compile("undefined");
    const regex = engine.compile("$.filter(x => /^a\\/b$/u.test(x))");
    const tpl = engine.compile("`${$.a + `${$.b}`}` // trailing comment");
    const propNames = engine.compile("$.import && $.eval");
    expect([undef.ok, regex.ok, tpl.ok, propNames.ok]).toEqual([true, true, true, true]);
    if (!undef.ok || !regex.ok || !tpl.ok || !propNames.ok) return;

    expect(await undef.value.transform({})).toEqual({
      ok: true,
      value: { value: undefined, count: 0 },
    });
    expect(await regex.value.transform(["a/b", "c"])).toEqual({
      ok: true,
      value: { value: ["a/b"], count: 1 },
    });
    expect(await tpl.value.transform({ a: "x", b: 2 })).toEqual({
      ok: true,
      value: { value: "x2", count: 1 },
    });
    expect(await propNames.value.transform({ import: true, eval: true })).toEqual({
      ok: true,
      value: { value: true, count: 1 },
    });
  });

  it("never mutates the caller's input json on $.sort(), $.reverse(), $.splice(), or property writes", async () => {
    const original = [3, 1, 2];
    const sorted = engine.compile("$.sort((a, b) => a - b)");
    const reversed = engine.compile("$.reverse()");
    const spliced = engine.compile("($.splice(0, 1), $)");
    expect([sorted.ok, reversed.ok, spliced.ok]).toEqual([true, true, true]);
    if (!sorted.ok || !reversed.ok || !spliced.ok) return;

    expect(await sorted.value.transform(original)).toEqual({
      ok: true,
      value: { value: [1, 2, 3], count: 3 },
    });
    expect(original).toEqual([3, 1, 2]);

    expect(await reversed.value.transform(original)).toEqual({
      ok: true,
      value: { value: [2, 1, 3], count: 3 },
    });
    expect(original).toEqual([3, 1, 2]);

    expect(await spliced.value.transform(original)).toEqual({
      ok: true,
      value: { value: [1, 2], count: 2 },
    });
    expect(original).toEqual([3, 1, 2]);

    const obj = { nested: { count: 1 } };
    const writer = engine.compile("($.nested.count = 99, $.extra = 'x', $)");
    expect(writer.ok).toBe(true);
    if (!writer.ok) return;
    expect(await writer.value.transform(obj)).toEqual({
      ok: true,
      value: { value: { nested: { count: 99 }, extra: "x" }, count: 1 },
    });
    expect(obj).toEqual({ nested: { count: 1 } });
  });

  it("terminates an infinite loop at timeoutMs and recovers cleanly on the next query", async () => {
    const hang = engine.compile("(() => { while (true) {} })()");
    expect(hang.ok).toBe(true);
    if (!hang.ok) return;

    const start = performance.now();
    const timedOut = await hang.value.transform({}, { timeoutMs: 150 });
    expect(timedOut).toMatchObject({ ok: false, error: { kind: "timeout" } });
    expect(performance.now() - start).toBeLessThan(2000);

    const healthy = engine.compile("$.x + 1");
    expect(healthy.ok).toBe(true);
    if (!healthy.ok) return;
    expect(await healthy.value.transform({ x: 41 })).toEqual({
      ok: true,
      value: { value: 42, count: 1 },
    });
  });

  it("cancels a running infinite loop via AbortSignal and recovers cleanly", async () => {
    const hang = engine.compile("(() => { while (true) {} })()");
    expect(hang.ok).toBe(true);
    if (!hang.ok) return;

    const preAborted = AbortSignal.abort();
    expect(await hang.value.transform({}, { signal: preAborted })).toMatchObject({
      ok: false,
      error: { kind: "aborted" },
    });

    const controller = new AbortController();
    const pending = hang.value.transform({}, { signal: controller.signal, timeoutMs: 5000 });
    setTimeout(() => {
      controller.abort();
    }, 80);
    expect(await pending).toMatchObject({ ok: false, error: { kind: "aborted" } });

    const healthy = engine.compile("$.ok");
    expect(healthy.ok).toBe(true);
    if (!healthy.ok) return;
    expect(await healthy.value.transform({ ok: true })).toEqual({
      ok: true,
      value: { value: true, count: 1 },
    });
  });

  it("blocks sandbox escapes: prototype constructors, eval, import, process, require, and fetch", async () => {
    const globals = engine.compile(
      "typeof process === 'undefined' && typeof require === 'undefined' && typeof fetch === 'undefined' && typeof globalThis === 'undefined'",
    );
    expect(globals.ok).toBe(true);
    if (!globals.ok) return;
    expect(await globals.value.transform({})).toEqual({
      ok: true,
      value: { value: true, count: 1 },
    });

    // Lexical syntax rejections at compile() time
    for (const blocked of [
      "eval('1+1')",
      "eval?.('1+1')",
      "(0, eval)('return this')",
      "\\u0065val('1+1')",
      "import('node:fs')",
      "import.meta",
      "//\rimport('data:text/javascript,1')",
      "//\u2028import('data:text/javascript,1')",
      "//\u2029import('data:text/javascript,1')",
      '$.return / import("data:text\\u002fjavascript,1") / 1',
      '(() => { let x = 1; return x++ / import("data:text\\u002fjavascript,1") / 1; })()',
      '(() => { const of = 1; return of / import("data:text\\u002fjavascript,1") / 1; })()',
      '(() => { const await = 1; return await / import("data:text\\u002fjavascript,1") / 1; })()',
      '$\u00a0/ import("data:text\\u002fjavascript,1") / 1',
      "Function('return this')()",
      "1); process.exit(1); (1",
    ]) {
      const res = engine.compile(blocked);
      expect(res.ok, `expected syntax rejection for ${blocked}`).toBe(false);
      if (!res.ok) expect(res.error.kind).toBe("syntax");
    }

    // Runtime sandbox escape attempts via prototype constructors & VM realm boundaries
    for (const attempt of [
      "(0, (() => {}).constructor)('return this')()",
      "(0, (async () => {}).constructor)('return this')()",
      "(0, (function* () {}).constructor)('return this')()",
      "(0, (async function* () {}).constructor)('return this')()",
      "$.constructor.constructor('return process')()",
      "[].constructor.constructor('return this')()",
      "Object.getPrototypeOf(() => {}).constructor('return this')()",
      "Object.prototype.polluted = 1",
    ]) {
      const compiled = engine.compile(attempt);
      expect(compiled.ok, `expected compile ok for runtime block test ${attempt}`).toBe(true);
      if (!compiled.ok) continue;
      const res = await compiled.value.transform({ a: 1 });
      expect(res.ok, `expected runtime failure for ${attempt}`).toBe(false);
      if (!res.ok) expect(res.error.kind).toBe("runtime");
    }
  });

  it("reports syntax, runtime, zero-timeout, and non-JSON value errors cleanly", async () => {
    const empty = engine.compile("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.kind).toBe("syntax");

    const badSyntax = engine.compile("$.filter(");
    expect(badSyntax.ok).toBe(false);
    if (!badSyntax.ok) expect(badSyntax.error.kind).toBe("syntax");

    const badRuntime = engine.compile("$.missing.deep");
    expect(badRuntime.ok).toBe(true);
    if (!badRuntime.ok) return;
    const res = await badRuntime.value.transform({});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.kind).toBe("runtime");

    expect(await badRuntime.value.transform({}, { timeoutMs: 0 })).toMatchObject({
      ok: false,
      error: { kind: "timeout" },
    });

    const nonJsonInput = engine.compile("$");
    expect(nonJsonInput.ok).toBe(true);
    if (!nonJsonInput.ok) return;
    expect(await nonJsonInput.value.transform({ n: 1n })).toMatchObject({
      ok: false,
      error: { kind: "runtime" },
    });

    const fnResult = engine.compile("() => 1");
    expect(fnResult.ok).toBe(true);
    if (!fnResult.ok) return;
    expect(await fnResult.value.transform({})).toMatchObject({
      ok: false,
      error: { kind: "runtime" },
    });
  });
});

describe("JS worker servers and scanner unit checks", () => {
  it("runs createJsNodeServer in-thread and refuses invalid tasks or malformed JSON", async () => {
    const serve = createJsNodeServer();
    expect(await serve({ kind: "js", query: "$.a * 2", json: '{"a":21}' })).toEqual({
      ok: true,
      value: { value: 42, count: 1 },
    });
    expect(await serve({ kind: "js", query: "$", json: "{" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    expect(await serve({ kind: "jsonpath", query: "$", json: "1" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    expect(await serve({ kind: "js", query: "$.a +", json: "{}" })).toMatchObject({
      ok: false,
      error: { kind: "syntax" },
    });
    expect(await serve({ kind: "js", query: "(() => { throw 'boom'; })()", json: "{}" })).toEqual({
      ok: false,
      error: { kind: "runtime", message: "boom" },
    });
  });

  it("runs createJsWebServer in-thread and hardens a dedicated target scope", async () => {
    const serve = createJsWebServer();
    expect(await serve({ kind: "js", query: "$.map(x => x + 1)", json: "[1,2]" })).toEqual({
      ok: true,
      value: { value: [2, 3], count: 2 },
    });
    expect(await serve({ kind: "js", query: "undefined", json: "null" })).toEqual({
      ok: true,
      value: { value: undefined, count: 0 },
    });
    expect(await serve({ kind: "js", query: "() => 1", json: "null" })).toMatchObject({
      ok: false,
      error: { kind: "runtime" },
    });
    expect(await serve({ kind: "js", query: "$", json: "{" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
    expect(await serve({ kind: "release", keys: [] })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });

    // Verify stripWorkerGlobals removes dangerous globals from a prototype + instance without touching Node's own globals.
    const proto: Record<string, unknown> = {
      fetch: () => undefined,
      navigator: { userAgent: "x" },
    };
    const scope: Record<string, unknown> = Object.create(proto) as Record<string, unknown>;
    scope.WebSocket = () => undefined;
    stripWorkerGlobals(scope);
    expect([scope.fetch, scope.navigator, scope.WebSocket]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("rejects malformed lexical constructs in scanJsExpression", () => {
    for (const bad of [
      "/* unterminated",
      "'unterminated",
      "`unterminated",
      "`ok ${1 + 2`",
      "/unterminated",
      "1 + ]",
      "(1 + 2",
      "x".repeat(10_001),
    ]) {
      const res = scanJsExpression(bad);
      expect(res.ok, `expected scan failure for ${bad.slice(0, 20)}`).toBe(false);
    }
    expect(scanJsExpression("$.a / 2 + $.b?.c + [...$.d].length + .5").ok).toBe(true);
  });
});
