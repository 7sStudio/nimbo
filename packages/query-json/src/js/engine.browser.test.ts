// Browser (Chromium) and Web Worker-backed tests for createJsExprEngine:
// verifies timeout termination, AbortSignal cancellation, input immutability, constructor lockdown,
// and stripped network/storage globals inside a real module Web Worker.
import { afterAll, describe, expect, it } from "vitest";

import { createJsExprEngine } from "./engine.ts";

const engine = createJsExprEngine();
afterAll(() => engine.dispose());

describe("createJsExprEngine in a Web Worker", () => {
  it("transforms JSON without mutating the caller's input", async () => {
    const input = [3, 1, 2];
    const compiled = engine.compile("$.sort((a, b) => a - b)");
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(await compiled.value.transform(input)).toEqual({
      ok: true,
      value: { value: [1, 2, 3], count: 3 },
    });
    expect(input).toEqual([3, 1, 2]);
  });

  it("stops an infinite loop past timeoutMs and recovers on the next query", async () => {
    const hang = engine.compile("(() => { while (true) {} })()");
    expect(hang.ok).toBe(true);
    if (!hang.ok) return;
    const timedOut = await hang.value.transform({}, { timeoutMs: 120 });
    expect(timedOut).toMatchObject({ ok: false, error: { kind: "timeout" } });

    const next = engine.compile("$.n * 2");
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    expect(await next.value.transform({ n: 21 })).toEqual({
      ok: true,
      value: { value: 42, count: 1 },
    });
  });

  it("stops an infinite loop when AbortSignal aborts", async () => {
    const hang = engine.compile("(() => { while (true) {} })()");
    expect(hang.ok).toBe(true);
    if (!hang.ok) return;
    const controller = new AbortController();
    const pending = hang.value.transform({}, { signal: controller.signal, timeoutMs: 30_000 });
    setTimeout(() => {
      controller.abort();
    }, 60);
    expect(await pending).toMatchObject({ ok: false, error: { kind: "aborted" } });
  });

  it("blocks constructor escapes and strips network/storage globals in the Web Worker", async () => {
    const globals = engine.compile(
      [
        "typeof fetch",
        "typeof XMLHttpRequest",
        "typeof WebSocket",
        "typeof EventSource",
        "typeof BroadcastChannel",
        "typeof Worker",
        "typeof SharedWorker",
        "typeof importScripts",
        "typeof indexedDB",
        "typeof caches",
        "typeof navigator",
        "typeof postMessage",
        "typeof (() => {}).constructor",
        "typeof (async () => {}).constructor",
        "typeof (function* () {}).constructor",
        "typeof (async function* () {}).constructor",
      ].join(" + ',' + "),
    );
    expect(globals.ok).toBe(true);
    if (!globals.ok) return;
    const expected = Array.from({ length: 16 }, () => "undefined").join(",");
    expect(await globals.value.transform({})).toEqual({
      ok: true,
      value: { value: expected, count: 1 },
    });

    const escapeAttempt = engine.compile("(0, (() => {}).constructor)('return this')()");
    expect(escapeAttempt.ok).toBe(true);
    if (!escapeAttempt.ok) return;
    expect(await escapeAttempt.value.transform({})).toMatchObject({
      ok: false,
      error: { kind: "runtime" },
    });
  });
});
