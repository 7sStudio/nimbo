import { expect, it } from "vitest";

import { notebookText, textconvFuncname } from "./textconv.js";

const notebook = `{
  "version": 1,
  "jsnb": "0.2.0",
  "cells": [
    {
      "id": "c_a1b2c3",
      "type": "markdown",
      "source": ["# Payments", "", "Create an intent."]
    },
    {
      "id": "c_d4e5f6",
      "type": "server",
      "source": ["const amount = 2000;", "export const intent = await create(amount);"],
      "meta": {
        "title": "Create intent",
        "lastEdit": { "by": "agent", "client": "mcp", "at": "2026-10-10T14:05:40Z" }
      }
    },
    {
      "id": "c_g7h8i9",
      "type": "client",
      "source": []
    }
  ],
  "outputs": {
    "c_d4e5f6": {
      "status": "error",
      "startedAt": "2026-10-10T14:05:41Z",
      "durationMs": 12,
      "outputs": [{ "kind": "stream", "stream": "stdout", "text": "secret value\\n" }],
      "error": { "name": "TypeError", "message": "boom", "frames": [], "raw": "TypeError: boom" }
    }
  }
}
`;

it("prints each cell's header and source, its saved run in one line, and nothing else", () => {
  expect(notebookText(notebook)).toBe(
    [
      "# %% markdown c_a1b2c3",
      "# Payments",
      "",
      "Create an intent.",
      "",
      "# %% server c_d4e5f6 · Create intent",
      "const amount = 2000;",
      "export const intent = await create(amount);",
      "# saved run: error (TypeError), 1 output",
      "",
      "# %% client c_g7h8i9",
      "",
    ].join("\n"),
  );
});

it("prints a file that is not a notebook unchanged", () => {
  for (const text of ["not json", '{ "version": 99, "cells": [] }', "[1, 2]", ""])
    expect(notebookText(text)).toBe(text);
  expect(notebookText('{ "version": 1, "cells": [] }')).toBe("");
});

it("gives cell headers a funcname pattern that matches them alone", () => {
  const pattern = new RegExp(textconvFuncname, "u");
  expect(pattern.test("# %% server c_d4e5f6 · Create intent")).toBe(true);
  expect(pattern.test("# Payments")).toBe(false);
});
