// A notebook as git's textconv driver prints it, for git diff, log -p and show: each cell as a header line (its type,
// id and title) and its source as it is, its saved run summed up in one line; no JSON quoting, no meta, no output
// values, so a diff shows what changed in the cells and nothing of the file's noise. Text that is not a notebook
// comes back as it is.
import { createIdGenerator } from "../model/ids.js";
import { parse } from "./parse.js";
import type { DocumentCell, SavedRun } from "./schema.js";

/** The name of the diff driver in git's config and in `.gitattributes` (`diff=nimbo`). */
export const textconvDriver = "nimbo";

/** A cell's header line starts with this, which the xfuncname regex below matches. */
const textconvCellMark = "# %%";

/** The `xfuncname` regex: a cell's header line. */
export const textconvFuncname = "^# %% .*$";

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? "" : "s"}`;

/** One line for a saved run: its status (and error's name), and how many outputs it showed. */
function runLine(run: SavedRun): string {
  const status = run.error === undefined ? run.status : `${run.status} (${run.error.name})`;
  return `# saved run: ${status}, ${plural(run.outputs.length, "output")}`;
}

function cellLines(cell: DocumentCell, run: SavedRun | undefined): string[] {
  const title =
    typeof cell.meta.title === "string" && cell.meta.title !== "" ? ` · ${cell.meta.title}` : "";
  return [
    `${textconvCellMark} ${cell.type} ${cell.id}${title}`,
    ...(cell.source === "" ? [] : cell.source.split("\n")),
    ...(run === undefined ? [] : [runLine(run)]),
  ];
}

/** The notebook `text` as readable text, or `text` itself when it is not a notebook this version reads. */
export function notebookText(text: string): string {
  // a cell the file gives no id prints the same placeholder every time, not a fresh random id
  const parsed = parse(text, { ids: createIdGenerator(() => 0) });
  if (!parsed.ok) return text;
  const { cells, outputs } = parsed.value.doc;
  const blocks = cells.map((cell) => cellLines(cell, outputs?.[cell.id]).join("\n"));
  return blocks.length === 0 ? "" : `${blocks.join("\n\n")}\n`;
}
