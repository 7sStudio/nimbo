// One generated subcommand end to end: its flags read and checked, its help, the daemon found (or started,
// for a mutating command), the y/N of a destructive command on a terminal, the call over HTTP, its output printed and
// the exit code of its runs. `nimbo workspace stop` with no daemon has nothing to stop, as `nimbo stop`.
import type { AnyCommand } from "@jsnb/core";
import { workspaceStop } from "@jsnb/core";

import { openSession, startsDaemon } from "../daemon/session.js";
import { silentDaemon } from "../daemon/frozen.js";
import { DaemonNotRunning, DaemonUnresponsive, nothingToStop } from "../errors/daemon.js";
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import { resultExit, resultText } from "../render/results.js";
import { beforeSession, completeInput, confirm } from "./complete.js";
import { commandHelp } from "./help.js";
import { wordsOf } from "./names.js";
import { parseCommandLine } from "./parse.js";

const takesConfirm = (command: AnyCommand): boolean => "confirm" in command.input.shape;

/** The call itself: the input completed, the y/N asked, the output printed. */
async function call(
  command: AnyCommand,
  line: Awaited<ReturnType<typeof parseCommandLine>>,
  io: Io,
): Promise<ExitCode> {
  const asked = await beforeSession(command, line.input, io);
  const session = await openSession(io, {
    start: startsDaemon(command),
    command: wordsOf(command),
  });
  try {
    const input = await completeInput(command, asked, session);
    if (command.tags.destructive && io.isTTY && !line.yes) await confirm(io, command);
    const yes = line.yes || (command.tags.destructive && io.isTTY);
    if (takesConfirm(command) && yes) input.confirm = true;
    const output = await session.call(command, input);
    await write(io.stdout, resultText(command.name, output, line.json));
    return resultExit(command.name, output);
  } finally {
    session.close();
  }
}

/** Runs `nimbo <domain> <verb> <argv>`; rejects with the failure, which the caller reports. */
export async function runGenerated(
  command: AnyCommand,
  argv: readonly string[],
  io: Io,
): Promise<ExitCode> {
  const line = await parseCommandLine(command, argv, io);
  if (line.help) {
    await writeHelp(io, "stdout", commandHelp(command));
    return exitCodes.ok;
  }
  try {
    return await call(command, line, io);
  } catch (error) {
    if (command !== workspaceStop || !(error instanceof DaemonNotRunning)) throw error;
    const { workspace } = error.data;
    const silent = await silentDaemon(workspace);
    if (silent !== undefined) throw new DaemonUnresponsive({ workspace, pid: silent.pid });
    await write(io.stderr, nothingToStop(workspace));
    return exitCodes.ok;
  }
}
