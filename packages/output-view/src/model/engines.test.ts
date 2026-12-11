// Tests engines.ts without an engine: no modes and no default then.
import { describe, expect, it } from "vitest";

import { availableModes, defaultMode, queryModes } from "./engines.js";

describe("without engines", () => {
  it("allows no mode and opens none", () => {
    expect(availableModes({})).toEqual([]);
    expect([defaultMode({}, "tree"), defaultMode({}, "grid")]).toEqual([undefined, undefined]);
    expect(queryModes).toEqual(["filter", "jsonpath"]);
  });
});
