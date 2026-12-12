// `nimbo errors`: notebook.errors, each failed cell with its run and its error's name, message and frames.
import { notebookErrors } from "@jsnb/core";

import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import { errorLines } from "../render/outputs.js";
import type { Shortcut } from "./shortcut.js";
import {
  notebookFlagHelp,
  notebookOption,
  positionalNotebook,
  readShortcut,
  withNotebook,
} from "./shortcut.js";

const help = `nimbo errors [notebook] [-n <notebook>]: list the cells whose last run failed

Prints each such cell with its run and the error's name, message and stack.

Flags:
${notebookFlagHelp}
  --json                  print { errors: [{ cell, execution, error }] } as JSON

API: notebook.errors
`;

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const rawArgs = readShortcut("errors", argv, notebookOption, { min: 0, max: 1 });
  if (rawArgs.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const args = positionalNotebook(rawArgs);
  const output = await withNotebook(
    io,
    args,
    { start: false, command: "errors" },
    (session, notebook) => session.call(notebookErrors, { notebook }),
  );
  if (args.json) {
    await write(io.stdout, `${JSON.stringify(output)}\n`);
    return exitCodes.ok;
  }
  const blocks = output.errors.map(
    ({ cell, execution, error }) =>
      `${cell} ${execution}\n${errorLines(error)
        .map((line) => `  ${line}`)
        .join("\n")}\n`,
  );
  await write(io.stdout, blocks.length === 0 ? "No cell's last run failed.\n" : blocks.join(""));
  return exitCodes.ok;
}

export const errorsShortcut: Shortcut = {
  name: "errors",
  summary: "list the cells whose last run failed",
  help,
  run,
};
