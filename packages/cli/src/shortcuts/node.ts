// `nimbo node install <version>`: node.install over the command's WebSocket, the version manager's lines
// (node.progress) on stderr as they come, then the Node installed. Every other `node` verb, and install given as
// `--version`, is the registry's generated command, unchanged.
import type { EventEnvelope } from "@jsnb/core";
import { nodeInstall, productName } from "@jsnb/core";

import { domainHelp } from "../commands/help.js";
import { runGenerated } from "../commands/invoke.js";
import { findCommand } from "../commands/names.js";
import { InvalidArguments } from "../errors/cli.js";
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut, withSession } from "./shortcut.js";

const installHelp = `nimbo node install <version>: install a Node version

Runs the version manager of this machine (nvm, else fnm, mise or asdf when it is the only one) with the version
(22, 22.3 or 22.3.0), its output on stderr as it comes, then prints + Node <version> (<manager>) and its path;
Ctrl-C leaves the install running, nimbo node cancel stops it. nimbo node versions lists the ones on offer; nimbo
node use makes the kernels run on one.

Flags:
  --json   print { manager, version, path } as JSON

API: node.install
`;

/** The verb and the rest: `nimbo --json node install 22` arrives as `node --json install 22`. */
function split(argv: readonly string[]): { verb: string | undefined; rest: readonly string[] } {
  const at = argv.findIndex((arg) => !arg.startsWith("-"));
  if (at === -1) return { verb: argv[0], rest: argv.slice(1) };
  return { verb: argv[at], rest: argv.filter((_arg, index) => index !== at) };
}

async function generated(
  verb: string | undefined,
  rest: readonly string[],
  io: Io,
): Promise<ExitCode> {
  const command = verb === undefined ? undefined : findCommand("node", verb);
  if (command !== undefined) return runGenerated(command, rest, io);
  if (verb === undefined || verb === "--help" || verb === "-h") {
    await writeHelp(io, verb === undefined ? "stderr" : "stdout", domainHelp("node") ?? []);
    return verb === undefined ? exitCodes.usage : exitCodes.ok;
  }
  throw new InvalidArguments(
    { argument: verb, command: "node" },
    `${productName} node has no verb ${verb}.`,
  );
}

async function install(rest: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("node install", rest, {}, { min: 1, max: 1 });
  if (args.help) {
    await writeHelp(io, "stdout", installHelp);
    return exitCodes.ok;
  }
  const version = args.positionals[0] ?? "";
  const output = await withSession(
    io,
    { start: true, command: "node install" },
    async (session) => {
      const progress = (event: EventEnvelope): void => {
        if (event.type !== "node.progress") return;
        const { line } = event.data;
        io.stderr.write(line.endsWith("\n") ? line : `${line}\n`);
      };
      // A gap or a late error only costs progress lines; the answer still comes.
      const ignore = (): undefined => undefined;
      const subscription = await session
        .socket()
        .subscribeWorkspace({ onEvent: progress, onGap: ignore, onError: ignore });
      try {
        return await session.socket().call(nodeInstall, { version });
      } finally {
        subscription.close();
      }
    },
  );
  const text = `+ Node ${output.version} (${output.manager})${output.path === null ? "" : ` ${output.path}`}\n`;
  await write(io.stdout, args.json ? `${JSON.stringify(output)}\n` : text);
  return exitCodes.ok;
}

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const { verb, rest } = split(argv);
  const positional = rest.some((arg) => !arg.startsWith("-"));
  const help = rest.some((arg) => ["--help", "-h"].includes(arg));
  if (verb === "install" && (positional || help)) return install(rest, io);
  return generated(verb, rest, io);
}

export const nodeShortcut: Shortcut = {
  name: "node",
  summary: "list, choose and install Node versions for the kernels",
  help: domainHelp("node") ?? [],
  run,
};
