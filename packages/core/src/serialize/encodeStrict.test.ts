// Tests encodeStrict: plain data passes, the first non-plain value fails with its path and type.
import { describe, expect, it } from "vitest";

import { decode } from "./decode.js";
import { encodeStrict } from "./encode.js";

class Stripe {
  readonly key = "sk";
}

describe("encodeStrict", () => {
  it("accepts plain data with cycles and every plain kind", () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const value = [
      null,
      undefined,
      true,
      1,
      2n,
      "s",
      { cycle },
      new Date(0),
      new Map(),
      new Set(),
      /x/,
      new Uint8Array(2),
    ];
    const result = encodeStrict(value);
    expect(result.ok).toBe(true);
    const json = result.ok && Array.isArray(result.json) ? result.json : [];
    expect(json).toHaveLength(value.length);
    expect(json[1]).toEqual({ $type: "undefined" });
  });

  it("refuses a class instance with its path and constructor name", () => {
    expect(encodeStrict({ args: [1, { client: new Stripe() }] })).toEqual({
      ok: false,
      error: { path: ["args", 1, "client"], type: "Stripe" },
    });
  });

  it("refuses functions and errors", () => {
    expect(encodeStrict([() => 1])).toEqual({ ok: false, error: { path: [0], type: "Function" } });
    expect(encodeStrict(new TypeError("x"))).toEqual({
      ok: false,
      error: { path: [], type: "TypeError" },
    });
  });
});

describe("encodeStrict on edge cases", () => {
  it("names Object for an instance whose prototype has no constructor name", () => {
    const proto = Object.create(Object.create(null) as object) as object;
    const result = encodeStrict({ x: Object.create(proto) as object });
    expect(result).toEqual({ ok: false, error: { path: ["x"], type: "Object" } });
  });

  it("carries bytes whole up to maxBytesPerValue and refuses beyond", () => {
    const bytes = new Uint8Array(4);
    const ok = encodeStrict(bytes, { maxBytesPerValue: 4 });
    expect(ok).toEqual({ ok: true, json: { $type: "bytes", length: 4, base64: "AAAAAA==" } });
    expect(encodeStrict({ b: new Uint8Array(5) }, { maxBytesPerValue: 4 })).toEqual({
      ok: false,
      error: { path: ["b"], type: "Uint8Array", bytes: 5 },
    });
  });

  it("refuses a symbol value instead of sending undefined", () => {
    expect(encodeStrict({ tag: Symbol("t") })).toEqual({
      ok: false,
      error: { path: ["tag"], type: "Symbol" },
    });
  });

  it("brings typed arrays, ArrayBuffers and DataViews back as their own class", () => {
    const strict = (value: unknown): unknown => {
      const result = encodeStrict(value);
      return result.ok ? decode(result.json) : result.error;
    };
    expect(strict(new Float64Array([1.5, -2]))).toEqual(new Float64Array([1.5, -2]));
    expect(strict(new BigInt64Array([3n]))).toEqual(new BigInt64Array([3n]));
    expect(strict(new Uint16Array(new ArrayBuffer(8), 2, 2))).toEqual(new Uint16Array(2));
    expect(strict(new Uint8Array([1, 2]).buffer)).toBeInstanceOf(ArrayBuffer);
    const view = strict(new DataView(new Uint8Array([7, 8]).buffer));
    expect(view instanceof DataView && view.getUint8(1)).toBe(8);
    expect(strict(new Uint8Array([4]))).toEqual(new Uint8Array([4]));
    expect(encodeStrict(new Uint8Array([4]))).toEqual({
      ok: true,
      json: { $type: "bytes", length: 1, base64: "BA==" },
    });
  });

  it("names bytes over the limit by their own class and counts their bytes", () => {
    const over = (value: unknown) => encodeStrict(value, { maxBytesPerValue: 4 });
    expect(over(new Float64Array(2))).toEqual({
      ok: false,
      error: { path: [], type: "Float64Array", bytes: 16 },
    });
    expect(over(new ArrayBuffer(8))).toMatchObject({ error: { type: "ArrayBuffer", bytes: 8 } });
    expect(over(new DataView(new ArrayBuffer(6)))).toMatchObject({
      error: { type: "DataView", bytes: 6 },
    });
  });

  it("reports the first failure only and applies no budgets", () => {
    const deep = Array.from({ length: 30 }).reduce<unknown>((inner) => [inner], 0);
    expect(encodeStrict(deep).ok).toBe(true);
    const result = encodeStrict([new Stripe(), () => 1]);
    expect(!result.ok && result.error.type).toBe("Stripe");
  });

  it("redacts strings, regexes, and UTF-8 bytes", () => {
    const mask = (text: string) => text.replaceAll("sk_test_1", "***");
    const result = encodeStrict(
      {
        secret: "sk_test_1",
        re: /sk_test_1/,
        buf: new TextEncoder().encode("token=sk_test_1"),
      },
      { redact: mask },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const wire = result.json as { secret: string; re: { source: string }; buf: unknown };
      expect(wire.secret).toBe("***");
      expect(wire.re.source).toBe("***");
      const decoded = decode(result.json) as {
        secret: string;
        re: RegExp;
        buf: Uint8Array;
      };
      expect(decoded.secret).toBe("***");
      expect(decoded.re).toBeInstanceOf(RegExp);
      expect(new TextDecoder().decode(decoded.buf)).toBe("token=***");
      expect((wire.buf as { length: number }).length).toBe(decoded.buf.length);
    }
  });

  it("keeps non-UTF-8 binary Float64Arrays intact under redact and aligns redacted TypedArrays for decode", () => {
    const mask = (text: string) => text.replaceAll("sk_test_12345678", "***");
    const floats = new Float64Array([1.5, -2.25, Math.PI]);
    const floatRes = encodeStrict(floats, { redact: mask });
    expect(floatRes.ok).toBe(true);
    if (floatRes.ok) {
      expect(decode(floatRes.json)).toEqual(floats);
    }

    const secretBytes = new TextEncoder().encode("sk_test_12345678");
    const u32 = new Uint32Array(
      secretBytes.buffer.slice(
        secretBytes.byteOffset,
        secretBytes.byteOffset + secretBytes.byteLength,
      ),
    );
    const u32Res = encodeStrict(u32, { redact: mask });
    expect(u32Res.ok).toBe(true);
    if (u32Res.ok) {
      const wire = u32Res.json as { length: number; view: string };
      expect(wire.view).toBe("Uint32Array");
      expect(wire.length).toBe(4);
      const rebuilt = decode(u32Res.json);
      expect(rebuilt).toBeInstanceOf(Uint32Array);
      const rebuiltBytes = new Uint8Array((rebuilt as Uint32Array).buffer);
      expect(new TextDecoder().decode(rebuiltBytes)).toBe("***\0");
    }
  });

  it("refuses excessively deep structures instead of overflowing the stack", () => {
    let deep: unknown = 0;
    for (let i = 0; i < 150; i += 1) deep = [deep];
    const result = encodeStrict(deep);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.type).toBe("TooDeep");
  });
});
