// `nimbo export`: notebook.export as HTML, Markdown (.md), or a standalone TypeScript script,
// written to a file named from the working folder or printed; outputs included unless --no-outputs, redacted by the daemon.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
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

type ExportFormat = "html" | "htmlApp" | "htmlCode" | "ts" | "markdown";

const help = `nimbo export [file] [-n <notebook>] [--format <fmt>] [--app] [--no-outputs]:
  export the notebook as HTML, Markdown (.md), or a TypeScript script

HTML export is self-contained: markdown and Mermaid diagrams rendered as static
SVG, code (omitted with --app), and each cell's last outputs with secrets
redacted; no script runs in it. Markdown export (.md or --format markdown)
produces GitHub-Flavored Markdown with fenced code blocks, tables, and Mermaid
blocks. With --ts (or a .ts file), exports server cells as a runnable
TypeScript script. Without a file, output goes to stdout.

Examples:
  nimbo export report.html               write the full HTML page
  nimbo export --app report.html         App Mode HTML (no code blocks)
  nimbo export report.md                 auto-detected Markdown export
  nimbo export --format markdown         Markdown export to stdout
  nimbo export --ts script.ts            standalone runnable TypeScript script
  nimbo export --no-outputs > code.html  HTML with code only

Flags:
${notebookFlagHelp}
  --format <fmt>          html | htmlApp | htmlCode | ts | markdown (or md)
  --html                  HTML export (the default)
  --markdown              GitHub-Flavored Markdown export (.md)
  --ts                    standalone runnable TypeScript script (server cells)
  --app                   App Mode HTML export: markdown and outputs only
  --no-outputs            leave cell outputs out (HTML and Markdown)
  --theme <light|dark>    pin one theme for HTML (default: the reader's)
  --json                  print { html, ts?, markdown? } as JSON

API: notebook.export
`;

const options = {
  ...notebookOption,
  format: { type: "string" },
  html: { type: "boolean" },
  markdown: { type: "boolean" },
  ts: { type: "boolean" },
  app: { type: "boolean" },
  // parseArgs reads --no-outputs as outputs: false (allowNegative)
  outputs: { type: "boolean" },
  theme: { type: "string" },
} as const;

export function parseExportFormat(
  raw: string | undefined,
  flags: { readonly html?: boolean; readonly markdown?: boolean; readonly ts?: boolean },
  file: string | undefined,
): ExportFormat {
  const chosen: string[] = [];
  if (raw !== undefined) chosen.push("--format");
  if (flags.html === true) chosen.push("--html");
  if (flags.markdown === true) chosen.push("--markdown");
  if (flags.ts === true) chosen.push("--ts");
  if (chosen.length > 1) {
    throw new InvalidArguments(
      { argument: chosen[1] ?? "--format", command: "export" },
      `conflicting export format flags: ${chosen.join(" and ")}.`,
    );
  }
  if (raw !== undefined) {
    if (raw === "md") return "markdown";
    if (
      raw === "html" ||
      raw === "htmlApp" ||
      raw === "htmlCode" ||
      raw === "ts" ||
      raw === "markdown"
    )
      return raw;
    throw new InvalidArguments(
      { argument: "--format", command: "export" },
      `--format must be html, htmlApp, htmlCode, ts, or markdown, not ${JSON.stringify(raw)}.`,
    );
  }
  if (flags.markdown === true) return "markdown";
  if (flags.ts === true) return "ts";
  if (flags.html === true) return "html";
  const lower = file?.toLowerCase();
  if (lower?.endsWith(".md") === true) return "markdown";
  if (lower?.endsWith(".ts") === true) return "ts";
  return "html";
}

/** The page written beside its target, then moved over it: a reader never sees half a page. */
async function writePage(target: string, content: string): Promise<void> {
  const existing = await lstat(target).catch(() => undefined);
  if (existing?.isSymbolicLink() === true || existing?.isDirectory() === true) {
    throw new InvalidArguments(
      { argument: target, command: "export" },
      `cannot overwrite ${target}: it is a symbolic link or directory.`,
    );
  }
  const folder = dirname(target);
  await mkdir(folder, { recursive: true });
  const suffix = `${String(process.pid)}-${randomBytes(6).toString("hex")}`;
  const temporary = join(folder, `.${basename(target)}.${suffix}.tmp`);
  try {
    await writeFile(temporary, content, { flag: "wx" });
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
  const file = args.positionals[0];
  const rawFormat = typeof args.values.format === "string" ? args.values.format : undefined;
  const requested = parseExportFormat(
    rawFormat,
    {
      html: args.values.html === true,
      markdown: args.values.markdown === true,
      ts: args.values.ts === true,
    },
    file,
  );
  if (args.values.app === true && args.values.outputs === false) {
    throw new InvalidArguments(
      { argument: "--no-outputs", command: "export" },
      "--app and --no-outputs cannot be combined.",
    );
  }
  if (args.values.app === true && requested !== "html" && requested !== "htmlApp") {
    throw new InvalidArguments(
      { argument: "--app", command: "export" },
      `--app is only supported for HTML export, not ${requested}.`,
    );
  }
  if (requested === "htmlApp" && args.values.outputs === false) {
    throw new InvalidArguments(
      { argument: "--no-outputs", command: "export" },
      "--format htmlApp and --no-outputs cannot be combined.",
    );
  }
  const format: ExportFormat =
    requested === "html" && args.values.app === true
      ? "htmlApp"
      : requested === "html" && args.values.outputs === false
        ? "htmlCode"
        : requested;
  const output = await withNotebook(
    io,
    args,
    { start: true, command: "export" },
    (session, notebook) =>
      session.call(notebookExport, {
        notebook,
        format,
        outputs: args.values.outputs !== false,
        app: args.values.app === true || format === "htmlApp",
        ...(theme === undefined ? {} : { theme }),
      }),
  );
  const body =
    format === "ts"
      ? (output.ts ?? "")
      : format === "markdown"
        ? (output.markdown ?? "")
        : output.html;
  if (file !== undefined) {
    const target = resolve(io.cwd, file);
    await writePage(target, body);
    if (args.json) {
      await write(io.stdout, `${JSON.stringify({ ...output, path: target })}\n`);
      return exitCodes.ok;
    }
    await write(io.stdout, `Exported ${file}\n`);
    return exitCodes.ok;
  }
  if (args.json) {
    await write(io.stdout, `${JSON.stringify(output)}\n`);
    return exitCodes.ok;
  }
  await write(io.stdout, body);
  return exitCodes.ok;
}

export const exportShortcut: Shortcut = {
  name: "export",
  summary: "export the notebook as HTML, Markdown (.md), or a .ts script",
  help,
  run,
};
