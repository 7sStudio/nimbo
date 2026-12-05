// `nimbo status`: workspace.info (the kernels' Node with it), and kernel.status and realm.status of every open notebook.
import type { KernelStatus, RealmStatus } from "@jsnb/core";
import { notebookGet, workspaceInfo } from "@jsnb/core";

import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { colourOn, stylesOf } from "../io/colour.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import { table } from "../render/table.js";
import { agentOf, declarationText } from "../daemon/agent.js";
import type { Session } from "../daemon/session.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut, withSession } from "./shortcut.js";

const help = `nimbo status: show the daemon, and the kernel and page of every open notebook

Prints the daemon's pid, folder, start time and versions, the Node the kernels start on, then each notebook of the
workspace: open or closed, its kernel's state and pid, whether a page is attached, and a conflict with the file on
disk, and who this CLI calls the daemon as: you, or the agent it names (--agent, NIMBO_AGENT, or a known agent's
environment), which decides whether its edits wait for review. A read-only command: with no daemon running it says
so and exits 3.

Flags:
  --json   print { workspace, cli: { agent, from }, notebooks: [{ path, open, kernel?, realm?, conflict?,
           recovered? }] } as JSON (workspace is what nimbo workspace info prints; agent is null for you)

API: workspace.info, notebook.get
`;

type NotebookStatus = {
  readonly path: string;
  readonly open: boolean;
  readonly kernel?: KernelStatus;
  readonly realm?: RealmStatus;
  readonly conflict?: { readonly cells: readonly string[] };
  readonly recovered?: string;
};

const conflictText = (n: NotebookStatus): string => {
  if (n.conflict === undefined) return "";
  return n.recovered === undefined ? "conflict" : `recovered text (${n.recovered})`;
};

const kernelText = (kernel: KernelStatus | undefined): string =>
  kernel === undefined
    ? ""
    : `kernel ${kernel.state}${kernel.pid === null ? "" : ` (pid ${String(kernel.pid)})`}`;

const realmText = (realm: RealmStatus | undefined): string => {
  if (realm === undefined) return "";
  return realm.attached ? `page attached (${realm.kind ?? "tab"})` : "no page";
};

const nodeFroms = {
  setting: "the kernel.nodePath setting",
  ".nvmrc": ".nvmrc",
  ".node-version": ".node-version",
  daemon: "the daemon's own",
} as const;

/** The kernels' Node and why, and a version .nvmrc asks for that nothing installed matches. */
function nodeText(info: {
  readonly nodeVersion: string;
  readonly nodeFrom: keyof typeof nodeFroms;
  readonly nodeWanted: {
    readonly file: string;
    readonly spec: string;
    readonly version: string | null;
  } | null;
}): string {
  const wanted = info.nodeWanted;
  const missing =
    wanted !== null && wanted.version === null
      ? `; ${wanted.file} asks for ${wanted.spec}, not installed (nimbo node install)`
      : "";
  return `Kernels start on Node ${info.nodeVersion} (${nodeFroms[info.nodeFrom]})${missing}\n`;
}

/** workspace.info, and each open notebook's kernel, page and conflict (notebook.get). */
async function reportOf(session: Session) {
  const info = await session.call(workspaceInfo, {});
  const notebooks: NotebookStatus[] = [];
  for (const { path, open } of info.notebooks) {
    if (!open) notebooks.push({ path, open });
    else {
      const { notebook } = await session.call(notebookGet, { notebook: path });
      const { kernel, realm, conflict, recovered } = notebook;
      notebooks.push({
        path,
        open,
        kernel,
        realm,
        ...(conflict ? { conflict } : {}),
        ...(recovered ? { recovered } : {}),
      });
    }
  }
  return { info, notebooks };
}

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("status", argv, {}, { min: 0, max: 0 });
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const report = await withSession(io, { start: false, command: "status" }, reportOf);
  const declared = agentOf(io);
  if (args.json) {
    await write(
      io.stdout,
      `${JSON.stringify({ workspace: report.info, cli: { agent: declared.agent ?? null, from: declared.from }, notebooks: report.notebooks })}\n`,
    );
    return exitCodes.ok;
  }
  const { info } = report;
  const style = stylesOf(colourOn(io, "stdout"));
  const head = `${style.strong("Daemon")} pid ${String(info.pid)} for ${info.root}, started ${info.startedAt} ${style.dim(`(server ${info.serverVersion}, API ${String(info.apiVersion)})`)}\n${style.strong("Kernels")}${nodeText(info).slice("Kernels".length)}${style.strong("CLI")} calls as ${declarationText(declared)}\n`;
  const rows = report.notebooks.map((n) => [
    n.path,
    n.open ? "open" : "closed",
    kernelText(n.kernel),
    realmText(n.realm),
    conflictText(n),
  ]);
  // the notebook's path is the row's label; a closed one is dim, a conflict stands out
  const paint = (cell: string, column: number): string =>
    column === 0
      ? style.strong(cell)
      : cell === "closed"
        ? style.dim(cell)
        : column === 4
          ? style.error(cell)
          : cell;
  await write(
    io.stdout,
    rows.length === 0
      ? `${head}No notebooks in the workspace yet.\n`
      : `${head}${table(rows, undefined, paint)}`,
  );
  return exitCodes.ok;
}

export const statusShortcut: Shortcut = {
  name: "status",
  summary: "show the daemon and each open notebook's kernel and page",
  help,
  run,
};
