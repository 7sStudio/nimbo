// `nimbo export`: notebook.export's HTML page, written to a file named from the working folder or
// printed; outputs included unless --no-outputs, redacted by the daemon.
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { notebookExport } from "@jsnb/core";

import { InvalidArguments } from "../errors/cli.js";
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Shortcut } from "./shortcut.js";
import { notebookFlagHelp, notebookOption, readShortcut, withNotebook } from "./shortcut.js";

const help = `nimbo export [file] [-n <notebook>] [--app] [--ts] [--no-outputs] [--theme light|dark]: export the notebook as HTML or a standalone TypeScript script

HTML export is self-contained: markdown and Mermaid diagrams rendered as static SVG, code (omitted with --app), and each cell's last outputs with secrets redacted; no script runs in it.
With --ts, exports server cells as a clean runnable standalone TypeScript script.
Without a file the output goes to stdout.

Examples:
  nimbo export report.html                   write the full HTML page
  nimbo export --app report.html             App Mode report (markdown + outputs, no code)
  nimbo export --ts script.ts                standalone runnable TypeScript script
  nimbo export --no-outputs > code.html      HTML with code only

Flags:
${notebookFlagHelp}
  --html                  HTML export (the default)
  --ts                    standalone runnable TypeScript script (server cells)
  --app                   App Mode HTML export: markdown and outputs only, no code cells
  --no-outputs            leave the outputs out (HTML only)
  --theme <light|dark>    pin one theme (default: the reader's)
  --json                  print { html, ts? } as JSON

API: notebook.export
`;

const options = {
  ...notebookOption,
  html: { type: "boolean" },
  ts: { type: "boolean" },
  app: { type: "boolean" },
  // parseArgs reads --no-outputs as outputs: false (allowNegative)
  outputs: { type: "boolean" },
  theme: { type: "string" },
} as const;

/** The page written beside its target, then moved over it: a reader never sees half a page. */
async function writePage(target: string, content: string): Promise<void> {
  const temporary = join(dirname(target), `.${basename(target)}.${String(process.pid)}.tmp`);
  try {
    await writeFile(temporary, content);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("export", argv, options, { min: 0, max: 1 });
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const theme = args.values.theme;
  if (theme !== undefined && theme !== "light" && theme !== "dark")
    throw new InvalidArguments(
      { argument: "--theme", command: "export" },
      `--theme is light or dark, not ${JSON.stringify(theme)}.`,
    );
  const asTs = args.values.ts === true;
  const output = await withNotebook(
    io,
    args,
    { start: true, command: "export" },
    (session, notebook) =>
      session.call(notebookExport, {
        notebook,
        format: asTs ? "ts" : "html",
        outputs: args.values.outputs !== false,
        app: args.values.app === true,
        ...(theme === undefined ? {} : { theme }),
      }),
  );
  if (args.json) {
    await write(io.stdout, `${JSON.stringify(output)}\n`);
    return exitCodes.ok;
  }
  const body = asTs ? (output.ts ?? "") : output.html;
  const file = args.positionals[0];
  if (file === undefined) {
    await write(io.stdout, body);
    return exitCodes.ok;
  }
  const target = resolve(io.cwd, file);
  await writePage(target, body);
  await write(io.stdout, `Exported ${file}\n`);
  return exitCodes.ok;
}

export const exportShortcut: Shortcut = {
  name: "export",
  summary: "export the notebook as one HTML page, to a file or stdout",
  help,
  run,
};
