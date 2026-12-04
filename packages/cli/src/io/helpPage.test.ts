// The help's layout (a hand-written page read into blocks, wrapped at two widths with hanging indents), its wording
// (no API name in a summary on the root page, every page within 80 columns) and when it is coloured: a terminal,
// NO_COLOR, FORCE_COLOR, TERM=dumb and --color, through `run` as the bin calls it.
import { describe, expect, it } from "vitest";

import { testIo } from "../fixtures/io.js";
import { startHere } from "../help.js";
import { run } from "../run.js";
import { shortcuts } from "../shortcuts/all.js";
import { renderHelp, rows } from "./helpPage.js";

const source = `nimbo demo <cell> [--fast]: run a demo cell (demo.run)

Runs the cell named on the command line and waits for it, then prints what it printed; a long
description is joined and wrapped again to the width.

Flags:
  -n, --notebook <path>   the notebook's path from the workspace root, whatever the working folder; defaults to
                          NIMBO_NOTEBOOK
  --fast                  skip the checks
  --json                  print { executions } as JSON
`;

const escape = "\u001b";

describe("a help page's layout", () => {
  it("puts the summary first and the usage under its heading, and wraps to 80 columns", () => {
    expect(renderHelp(source, { width: 80, colour: false }).split("\n")).toEqual([
      "run a demo cell (demo.run)",
      "",
      "Usage:",
      "  nimbo demo <cell> [--fast]",
      "",
      "Runs the cell named on the command line and waits for it, then prints what it",
      "printed; a long description is joined and wrapped again to the width.",
      "",
      "Flags:",
      "  -n, --notebook <path>   the notebook's path from the workspace root, whatever",
      "                          the working folder; defaults to NIMBO_NOTEBOOK",
      "  --fast                  skip the checks",
      "  --json                  print { executions } as JSON",
      "",
    ]);
  });

  it("wraps the same page to 120 columns, a row's text under itself", () => {
    expect(renderHelp(source, { width: 120, colour: false }).split("\n")).toEqual([
      "run a demo cell (demo.run)",
      "",
      "Usage:",
      "  nimbo demo <cell> [--fast]",
      "",
      "Runs the cell named on the command line and waits for it, then prints what it printed; a long description is joined and",
      "wrapped again to the width.",
      "",
      "Flags:",
      "  -n, --notebook <path>   the notebook's path from the workspace root, whatever the working folder; defaults to",
      "                          NIMBO_NOTEBOOK",
      "  --fast                  skip the checks",
      "  --json                  print { executions } as JSON",
      "",
    ]);
  });

  it("styles headings bold, names in the accent colour and placeholders dim when colour is on", () => {
    const text = renderHelp(source, { width: 80, colour: true });
    expect(text).toContain(`${escape}[1mFlags:${escape}[22m`);
    expect(text).toContain(`${escape}[36m--fast${escape}[39m`);
    expect(text).toContain(`${escape}[36m--notebook${escape}[39m ${escape}[2m<path>${escape}[22m`);
    expect(text).toContain(
      `${escape}[36mnimbo${escape}[39m ${escape}[36mdemo${escape}[39m ${escape}[2m<cell>${escape}[22m [${escape}[36m--fast${escape}[39m]`,
    );
    // the same layout: only the escapes differ
    expect(text.replaceAll(new RegExp(`${escape}\\[\\d+m`, "gu"), "")).toBe(
      renderHelp(source, { width: 80, colour: false }),
    );
  });

  it("keeps every line of the root help within the width when it is not a terminal", async () => {
    const io = testIo({ cwd: "/" });
    expect(await run(["--help"], io)).toBe(0);
    expect(io.out()).not.toContain(escape);
    expect(
      Math.max(
        ...io
          .out()
          .split("\n")
          .map((line) => line.length),
      ),
    ).toBeLessThanOrEqual(80);
  });
});

describe("a help page's API line and long words", () => {
  it("shows a paragraph starting API: dim, after the rest", () => {
    const page = `nimbo demo: run a demo cell\n\nRuns it.\n\nAPI: demo.run\n`;
    expect(renderHelp(page, { width: 80, colour: false }).split("\n").slice(-2)).toEqual([
      "API: demo.run",
      "",
    ]);
    expect(renderHelp(page, { width: 80, colour: true })).toContain(
      `${escape}[2mAPI: demo.run${escape}[22m`,
    );
  });

  it("cuts a list of choices too long for its column after a |", () => {
    const page = [
      rows([["--op <op>", "takes =|!=|>|>=|<|<=|contains|startsWith|matches|exists, or a list"]]),
    ];
    const lines = renderHelp(page, { width: 40, colour: false }).split("\n");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(40);
    expect(lines.join("").replaceAll(" ", "")).toContain(
      "=|!=|>|>=|<|<=|contains|startsWith|matches|exists,",
    );
  });
});

describe("the help pages' wording", () => {
  const apiName = /\b[a-z]+\.[a-z][A-Za-z]*\b/u;

  it.each(shortcuts.map((shortcut) => [shortcut.name, shortcut.summary]))(
    "%s's line on the root page names no API command",
    (_name, summary) => {
      expect(summary).not.toMatch(apiName);
    },
  );

  it("the first commands on the root page say what they do without an API name", () => {
    for (const [, words] of startHere) expect(words).not.toMatch(apiName);
  });

  it.each(shortcuts.map((shortcut) => [shortcut.name, shortcut.help]))(
    "%s's own page fits 80 columns, piped",
    (_name, page) => {
      const text = renderHelp(page, { width: 80, colour: false });
      expect(text).not.toContain(escape);
      expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(80);
    },
  );
});

/** The root help's stdout and the exit code, on a terminal unless the options say otherwise. */
async function rootHelp(argv: readonly string[], env: Record<string, string> = {}, tty = true) {
  const io = testIo({ cwd: "/", outputIsTTY: tty, errorIsTTY: tty, env });
  const code = await run(argv, io);
  return { code, out: io.out(), err: io.err() };
}

describe("when help is coloured", () => {
  it("is coloured on a terminal", async () => {
    expect((await rootHelp(["--help"])).out).toContain(escape);
  });

  it.each([
    ["NO_COLOR is set", { NO_COLOR: "1" }],
    ["FORCE_COLOR is 0", { FORCE_COLOR: "0" }],
    ["TERM is dumb", { TERM: "dumb" }],
  ])("is plain on a terminal when %s", async (_why, env) => {
    expect((await rootHelp(["--help"], env)).out).not.toContain(escape);
  });

  it("is plain when stdout is not a terminal, and an empty NO_COLOR changes nothing", async () => {
    expect((await rootHelp(["--help"], {}, false)).out).not.toContain(escape);
    expect((await rootHelp(["--help"], { NO_COLOR: "" })).out).toContain(escape);
  });

  it("is coloured off a terminal with FORCE_COLOR=1 or --color=always, and plain with --color=never", async () => {
    expect((await rootHelp(["--help"], { FORCE_COLOR: "1" }, false)).out).toContain(escape);
    expect((await rootHelp(["--color=always", "--help"], {}, false)).out).toContain(escape);
    expect((await rootHelp(["--help", "--color=never"], { FORCE_COLOR: "1" })).out).not.toContain(
      escape,
    );
  });

  it("refuses a --color it does not know, with exit 2", async () => {
    const result = await rootHelp(["--color=sometimes", "--help"], {}, false);
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/^InvalidArguments: --color takes auto, always or never/u);
  });

  it("names an error in red on a terminal's stderr only", async () => {
    expect((await rootHelp(["nosuch"])).err).toContain(
      `${escape}[1;31mInvalidArguments${escape}[0m: `,
    );
    expect((await rootHelp(["nosuch"], {}, false)).err).toMatch(/^InvalidArguments: /u);
  });
});
