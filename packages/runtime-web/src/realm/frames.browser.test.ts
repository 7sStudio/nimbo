// Tests Safari & Firefox stack frame parsing (`fn@url:line:col`, `@url:line:col`, `async*fn@url:line:col`),
// internal/native frame filtering in userStackOf, and stray ErrorEvent attribution.
import { describe, expect, it } from "vitest";

import { createCellFiles } from "./files.js";
import { cellOfStack, framesOf, userStackOf } from "./frames.js";

const emptyMap = (file: string): string =>
  JSON.stringify({ version: 3, file, sources: [file], names: [], mappings: "" });

describe("Safari and Firefox stack frames", () => {
  it("parses fn@url:line:col, async*fn@url:line:col, and anonymous @url:line:col frames", () => {
    const files = createCellFiles();
    const cellUrl = "jsnb:///test.nimbo.ts/c_safari1.ts";
    files.register("c_safari1", emptyMap(cellUrl));

    const stack = [
      "helper@jsnb:///test.nimbo.ts/c_safari1.ts:14:9",
      "async*runCell@jsnb:///test.nimbo.ts/c_safari1.ts:22:3",
      "global code@jsnb:///test.nimbo.ts/c_safari1.ts:1:1",
      "@https://cdn.example.com/lib.js:42:7",
      "forEach@[native code]",
    ].join("\n");

    const frames = framesOf(stack, files);
    expect(frames).toEqual([
      { cell: "c_safari1", line: 14, col: 9, fn: "helper" },
      { cell: "c_safari1", line: 22, col: 3, fn: "runCell" },
      { cell: "c_safari1", line: 1, col: 1 },
      { file: "https://cdn.example.com/lib.js", line: 42, col: 7 },
    ]);
    expect(cellOfStack(stack, files)).toBe("c_safari1");
  });

  it("strips runtime-web internal frames and [native code] in userStackOf while keeping message lines with @", () => {
    const files = createCellFiles();
    const cellUrl = "jsnb:///test.nimbo.ts/c_ff0001.ts";
    files.register("c_ff0001", emptyMap(cellUrl));
    const internalUrl = new URL("/src/realm/execute.ts", location.origin).href;

    const stack = [
      "Error: invalid email user@example.com",
      `boom@${cellUrl}:7:12`,
      `evaluate@${internalUrl}:80:10`,
      "forEach@[native code]",
      "@https://example.org/dep.js:3:4",
    ].join("\n");

    const cleaned = userStackOf(stack, files);
    expect(cleaned).toBe(
      [
        "Error: invalid email user@example.com",
        `boom@${cellUrl}:7:12`,
        "@https://example.org/dep.js:3:4",
      ].join("\n"),
    );
  });
});
