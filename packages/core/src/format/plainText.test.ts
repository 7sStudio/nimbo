// Tests plain-text `.nimbo.ts` serialization, parsing, escaping, and round-trips.
import { describe, expect, it } from "vitest";

import { createIdGenerator } from "../model/ids.js";
import { notebookName, notebookPageName } from "../model/notebookName.js";
import { parse } from "./parse.js";
import { parsePlainText, serializePlainText } from "./plainText.js";
import type { NotebookDocument } from "./schema.js";
import { serializeForPath } from "./serialize.js";

const sequenceIds = () => {
  let k = 0;
  return createIdGenerator(() => {
    k = (k + 1) % 36;
    return k / 36;
  });
};

const doc: NotebookDocument = {
  version: 1,
  cells: [
    {
      id: "c_000001",
      type: "markdown",
      source: "# Demo\n\nCode example with `/* comment */` inside.",
      meta: { collapsed: true },
      extra: {},
    },
    {
      id: "c_000002",
      type: "server",
      source: 'export const greeting = "hello";\n// %% [client] literal comment in code',
      meta: { title: 'Load "data"', manual: true, showBindings: true },
      extra: {},
    },
    {
      id: "c_000003",
      type: "client",
      source: "display.text(await greeting);",
      meta: {},
      extra: {},
    },
    {
      id: "c_000004",
      type: "server",
      source: "",
      meta: {},
      extra: {},
    },
  ],
  extra: {},
};

describe("plain-text .nimbo.ts format", () => {
  it("serializes cleanly as valid TypeScript and drops transient UI chrome", () => {
    const text = serializePlainText(doc);
    expect(text).toContain("// %% [markdown] id=c_000001");
    expect(text).toContain('title="Load \\"data\\""');
    expect(text).toContain("manual");
    expect(text).not.toContain("collapsed");
    expect(text).not.toContain("showBindings");
    expect(text).toContain("/* comment *\\/");
    expect(text).toContain("// \\%% [client] literal comment in code");
  });

  it("round-trips cells, durable metadata, and escaped markers losslessly", () => {
    const text = serializeForPath(doc, "demo.nimbo.ts");
    const parsed = parse(text, { ids: sequenceIds(), path: "demo.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.freshIds.size).toBe(0);
    expect(
      parsed.value.doc.cells.map((c) => ({ id: c.id, type: c.type, source: c.source })),
    ).toEqual(doc.cells.map((c) => ({ id: c.id, type: c.type, source: c.source })));
    expect(parsed.value.doc.cells[1]?.meta).toEqual({ title: 'Load "data"', manual: true });
    expect(parsed.value.doc.cells[0]?.meta).toEqual({});
  });

  it("round-trips an empty notebook", () => {
    const empty: NotebookDocument = { version: 1, cells: [], extra: {} };
    const text = serializePlainText(empty);
    expect(text).toBe("// nimbo notebook\n");
    const parsed = parse(text, { ids: sequenceIds(), path: "empty.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.doc.cells).toEqual([]);
  });

  it("assigns fresh IDs when hand-authored markers omit id", () => {
    const hand = [
      "// %% [markdown]",
      "/*\n# Title\n*/",
      "",
      '// %% [server] title="Step 1"',
      "const x = 42;",
      "",
    ].join("\n");
    const parsed = parsePlainText(hand, { ids: sequenceIds(), path: "hand.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.freshIds.size).toBeGreaterThan(0);
    expect(parsed.value.doc.cells).toHaveLength(2);
    expect(parsed.value.doc.cells[0]?.source).toBe("# Title");
    expect(parsed.value.doc.cells[1]?.meta).toEqual({ title: "Step 1" });
  });

  it("imports a plain .ts file without markers as one server cell", () => {
    const plain = "const n = 1;\nn + 2;\n";
    const parsed = parse(plain, { ids: sequenceIds(), path: "script.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.freshIds.size).toBeGreaterThan(0);
    expect(parsed.value.doc.cells).toHaveLength(1);
    expect(parsed.value.doc.cells[0]?.type).toBe("server");
    expect(parsed.value.doc.cells[0]?.source).toBe("const n = 1;\nn + 2;");
  });

  it("gives a copied cell, or one with an invalid id, an id of its own", () => {
    const raw =
      "// %% [server] id=c_000001\n1\n\n// %% [server] id=c_000001\n2\n\n// %% [client] id=nope\n3\n";
    const parsed = parse(raw, { ids: sequenceIds() });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const ids = parsed.value.doc.cells.map((cell) => cell.id);
    expect(ids[0]).toBe("c_000001");
    expect(new Set(ids).size).toBe(3);
    expect(parsed.value.freshIds).toEqual(new Set(ids.slice(1)));
    expect(parsed.value.doc.cells.map((cell) => cell.source)).toEqual(["1", "2", "3"]);
  });

  it("keeps the code above the first marker as a cell, and drops only the file's own header", () => {
    const code = '// @ts-nocheck\nimport { readFileSync } from "node:fs";';
    const parsed = parse(`${code}\n\n// %% [server] id=c_00000a\nconst a = 1;\n`, {
      ids: sequenceIds(),
      path: "a.nimbo.ts",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.doc.cells.map((cell) => [cell.type, cell.source])).toEqual([
      ["server", code],
      ["server", "const a = 1;"],
    ]);
    const again = parse(serializePlainText(parsed.value.doc), { ids: sequenceIds() });
    expect(again.ok && again.value.doc.cells).toEqual(parsed.value.doc.cells);

    const plain = parse("// nimbo notebook\n\n// %% [server] id=c_00000a\n1\n", {
      ids: sequenceIds(),
    });
    expect(plain.ok && plain.value.doc.cells).toHaveLength(1);
  });

  it("never lets a carriage return or a line separator in a cell or title start another cell", () => {
    const doc: NotebookDocument = {
      version: 1,
      cells: [
        {
          id: "c_000001",
          type: "server",
          source: "a\r// %% [client] id=c_zzzzzz\r\nb",
          meta: { title: "one\u2028two" },
          extra: {},
        },
      ],
      extra: {},
    };
    const parsed = parse(serializePlainText(doc), { ids: sequenceIds() });
    expect(parsed.ok && parsed.value.doc.cells).toEqual([
      { ...doc.cells[0], source: "a\n// %% [client] id=c_zzzzzz\nb" },
    ]);
  });

  it("maps .nimbo.ts and .jsnb URLs cleanly", () => {
    expect(notebookName("sub/demo.nimbo.ts")).toBe("sub/demo");
    expect(notebookName("sub/demo.jsnb")).toBe("sub/demo");
    expect(notebookPageName("sub/demo.nimbo.ts")).toBe("sub/demo.nimbo.ts");
    expect(notebookPageName("sub/demo.jsnb")).toBe("sub/demo");
  });

  it("never splits markdown cells containing // %% [server] or // %% [client] lines", () => {
    const mdWithMarkers: NotebookDocument = {
      version: 1,
      cells: [
        {
          id: "c_000001",
          type: "markdown",
          source: [
            "# Notebook format guide",
            "```ts",
            "// %% [server] id=c_999999",
            "export const x = 1;",
            "// %% [client]",
            "display.text(x);",
            "// %% [markdown]",
            "```",
          ].join("\n"),
          meta: {},
          extra: {},
        },
        {
          id: "c_000002",
          type: "server",
          source: "const real = 42;",
          meta: {},
          extra: {},
        },
      ],
      extra: {},
    };
    const serialized = serializePlainText(mdWithMarkers);
    const parsed = parse(serialized, { ids: sequenceIds(), path: "guide.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.doc.cells).toEqual(mdWithMarkers.cells);
  });

  it("round-trips literal *\\/ in markdown regexes and pre-escaped // \\%% [ in code bijectively", () => {
    const tricky: NotebookDocument = {
      version: 1,
      cells: [
        {
          id: "c_000001",
          type: "markdown",
          source: "Regex `/a*\\/b/` and `/c*\\\\/d/` alongside `/* block */`.",
          meta: {},
          extra: {},
        },
        {
          id: "c_000002",
          type: "server",
          source: [
            "// %% [server] plain marker",
            "// %%\t[client] tab marker",
            "// %%   [markdown] multi-space marker",
            "// \\%% [client] already escaped once",
            "// \\\\%% [server] already escaped twice",
          ].join("\n"),
          meta: {},
          extra: {},
        },
      ],
      extra: {},
    };
    const serialized = serializePlainText(tricky);
    const parsed = parse(serialized, { ids: sequenceIds(), path: "tricky.nimbo.ts" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.doc.cells).toEqual(tricky.cells);
  });

  it("strips leading UTF-8 BOM and tolerates trailing whitespace after */ in markdown", () => {
    const raw =
      "\uFEFF// %% [markdown] id=c_000001\n/*\n# BOM Title\n*/   \t \n\n// %% [server] id=c_000002\nconst x = 1;\n";
    const parsed = parse(raw, { ids: sequenceIds() });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      parsed.value.doc.cells.map((c) => ({ id: c.id, type: c.type, source: c.source })),
    ).toEqual([
      { id: "c_000001", type: "markdown", source: "# BOM Title" },
      { id: "c_000002", type: "server", source: "const x = 1;" },
    ]);

    const emptyWithBom = parse("\uFEFF// nimbo notebook\n", { ids: sequenceIds() });
    expect(emptyWithBom.ok && emptyWithBom.value.doc.cells).toEqual([]);
  });
});
