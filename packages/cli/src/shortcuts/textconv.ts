// `nimbo textconv <file>`: a notebook as readable text, the command git runs as the notebook text driver (the daemon
// keeps it installed while git.textconv is on). It reads the file and prints; no daemon, so `git log -p` stays fast. A file that is
// not a notebook this version reads is printed as it is.
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut } from "./shortcut.js";
import { notebookBytes } from "./textconvPrint.js";

const help = `nimbo textconv <file>: print a notebook as readable text, for git diff, log -p and show

Each cell as a "# %% <type> <id> · <title>" line and its source as it is, its saved run in one line; no JSON
quoting, meta or output values. A file that is not a notebook prints unchanged. git runs it on a temporary copy of
each notebook it shows: while the git.textconv setting is on (the default), the daemon sets this up in the
repository's own config and info/attributes, which never show as a change.

Examples:
  nimbo textconv demo.jsnb              the notebook as git diff will show it
  nimbo git textconv-status             whether the repository uses it
  nimbo config set git.textconv false   stop it

API: none (reads the file; no daemon)
`;

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("textconv", argv, {}, { min: 1, max: 1 });
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  await write(io.stdout, await notebookBytes(io.cwd, args.positionals[0] ?? ""));
  return exitCodes.ok;
}

export const textconvShortcut: Shortcut = {
  name: "textconv",
  summary: "print a notebook as readable text, for git",
  help,
  run,
};
