// `nimbo ls`: a notebook's cells from notebook.get, one line each: id, type, status, stale, who
// edited it last (`you` for the page and a CLI that named no agent, `agent` for MCP and a CLI that named one, with the
// agent's name, `disk` for an edit of the file outside nimbo that the daemon merged), its title
// (meta.title, set with `nimbo cell update --meta`) and the first line of its source. Who asked for the last run is in
// --json only: a column more would push the source off an 80-column terminal (nimbo outputs says it per cell).
import type { Cell } from "@jsnb/core";
import { actorOf, notebookGet } from "@jsnb/core";

import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import { firstLine, table } from "../render/table.js";
import type { Shortcut } from "./shortcut.js";
import { notebookFlagHelp, notebookOption, readShortcut, withNotebook } from "./shortcut.js";

const help = `nimbo ls [-n <notebook>]: list a notebook's cells

One line per cell: id, type, status, stale, edited by (you: the page or the CLI with no agent named; agent: MCP or
the CLI with an agent named, with the agent's name when it gave one; disk: an edit of the file outside nimbo), its title when it has one, and the first line of its
source. --json gives a stale cell's reason too: "edited since its last run", or "count changed in cell 2", and who
asked for the last run (runBy, runAgent: you or agent, as edited by; nimbo outputs <cell> says it too).

Set a title: nimbo cell update --cell <id> --meta '{"title":"Get a user"}' (null removes it).

Flags:
${notebookFlagHelp}
  --json                  print { notebook, cells: [{ id, type, status, stale, staleWhy, editedBy, agent, runBy,
                          runAgent, title, firstLine }], conflict?: { cells }, recovered? }
An open conflict with the file on disk, or unsaved text recovered from a session that ended, is named last.

API: notebook.get
`;

type EditedBy = {
  readonly editedBy: "you" | "agent" | "disk" | null;
  readonly agent: string | null;
};

const byWords = { user: "you", agent: "agent", external: "disk" } as const;

/** Who made the cell's last edit, as the daemon stamped it then. */
function editedBy(cell: Cell): EditedBy {
  const edit = cell.meta.lastEdit;
  if (edit === undefined) return { editedBy: null, agent: null };
  return { editedBy: byWords[edit.by], agent: edit.agent ?? null };
}

type RunBy = {
  readonly runBy: "you" | "agent" | "disk" | null;
  readonly runAgent: string | null;
};

/** Who asked for the cell's last run, by the rule edits go by. */
function runBy(cell: Cell): RunBy {
  const by = cell.lastExecution?.requestedBy;
  if (by === undefined) return { runBy: null, runAgent: null };
  return { runBy: byWords[actorOf(by)], runAgent: by.agent ?? null };
}

const editedText = ({ editedBy: by, agent }: EditedBy): string => {
  if (by === null) return "";
  return agent === null ? by : `${by} (${agent})`;
};

const rowOf = (cell: Cell) => ({
  id: cell.id,
  type: cell.type,
  status: cell.status,
  stale: cell.stale,
  staleWhy: cell.staleWhy ?? null,
  ...editedBy(cell),
  ...runBy(cell),
  title: cell.meta.title ?? null,
  firstLine: firstLine(cell.source, 72),
});

/** The open conflict in one line: its cells, and the recovery copy it came from. */
const conflictLine = (cells: readonly string[], recovered: string | undefined): string => {
  const what =
    recovered === undefined ? "Conflict with the file" : `Recovered unsaved text (${recovered})`;
  const on = cells.length === 0 ? "" : ` on ${cells.join(", ")}`;
  return `${what}${on}: nimbo notebook compare-disk shows it; reload or save --force.\n`;
};

async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("ls", argv, notebookOption, { min: 0, max: 0 });
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const state = await withNotebook(io, args, { start: false, command: "ls" }, (session, notebook) =>
    session.call(notebookGet, { notebook }),
  );
  const rows = state.notebook.cells.map(rowOf);
  const { conflict, recovered } = state.notebook;
  if (args.json) {
    const extra = { ...(conflict ? { conflict } : {}), ...(recovered ? { recovered } : {}) };
    await write(
      io.stdout,
      `${JSON.stringify({ notebook: state.notebook.path, cells: rows, ...extra })}\n`,
    );
    return exitCodes.ok;
  }
  const lines = rows.map((row) => [
    row.id,
    row.type,
    row.status,
    row.stale ? "stale" : "",
    editedText(row),
    row.title ?? "",
    row.firstLine,
  ]);
  await write(
    io.stdout,
    lines.length === 0 ? `${state.notebook.path} has no cells yet.\n` : table(lines),
  );
  if (conflict) await write(io.stdout, conflictLine(conflict.cells, recovered));
  return exitCodes.ok;
}

export const lsShortcut: Shortcut = {
  name: "ls",
  summary: "list a notebook's cells with their status",
  help,
  run,
};
