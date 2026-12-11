// Tests for the frozen `params` built-in: defaults to frozen `{}`, updates cleanly on replace,
// prevents mutation and prototype pollution, and keeps earlier snapshots immutable.
import { describe, expect, it } from "vitest";

import { createParams } from "./params.js";

describe("createParams", () => {
  it("starts as a frozen empty object and replaces with a fresh frozen snapshot", () => {
    const holder = createParams();
    const first = holder.current();
    expect(first).toEqual({});
    expect(Object.isFrozen(first)).toBe(true);

    const updated = holder.replace({ region: "EU", limit: 5, dryRun: true });
    expect(updated).toEqual({ region: "EU", limit: 5, dryRun: true });
    expect(holder.current()).toBe(updated);
    expect(Object.isFrozen(updated)).toBe(true);
    expect(first).toEqual({});

    const next = holder.replace({ region: "US" });
    expect(next).toEqual({ region: "US" });
    expect("limit" in next).toBe(false);
    expect(updated).toEqual({ region: "EU", limit: 5, dryRun: true });
  });

  it("refuses mutations and keeps __proto__ as a harmless own property", () => {
    const holder = createParams({ region: "EU" });
    const current: Record<string, unknown> = holder.current();
    expect(() => {
      current.region = "US";
    }).toThrow(TypeError);

    const protoPayload: Record<string, string | number | boolean> = { count: 2 };
    Object.defineProperty(protoPayload, "__proto__", { value: "safe", enumerable: true });
    const weird = holder.replace(protoPayload);
    expect(Object.getPrototypeOf(weird)).toBe(Object.prototype);
    expect(Object.hasOwn(weird, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(weird, "__proto__")?.value).toBe("safe");
    expect(weird.count).toBe(2);
  });
});
