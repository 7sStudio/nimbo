// Tests the plain JavaScript expression TransformEngine (`createJsExprEngine`).
import { describe, expect, it } from "vitest";

import { createJsExprEngine } from "./engine.ts";

describe("createJsExprEngine", () => {
  const engine = createJsExprEngine();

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

  it("shadows dangerous ambient globals", async () => {
    const compiled = engine.compile(
      "typeof process === 'undefined' && typeof fetch === 'undefined'",
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const result = await compiled.value.transform({});
    expect(result).toEqual({ ok: true, value: { value: true, count: 1 } });
  });

  it("reports syntax and runtime errors cleanly", async () => {
    const badSyntax = engine.compile("$.filter(");
    expect(badSyntax.ok).toBe(false);
    if (!badSyntax.ok) expect(badSyntax.error.kind).toBe("syntax");

    const badRuntime = engine.compile("$.missing.deep");
    expect(badRuntime.ok).toBe(true);
    if (!badRuntime.ok) return;
    const res = await badRuntime.value.transform({});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.kind).toBe("runtime");
  });
});
