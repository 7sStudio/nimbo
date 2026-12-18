// The notebook commands.
import { z } from "zod";

import { CellType } from "../model/cell.js";
import { NotebookDiff, TextDiff } from "../model/gitDiff.js";
import { CellId, ExecutionId, NotebookRef } from "../model/ids.js";
import { Execution, RunParams } from "../model/execution.js";
import { NotebookState } from "../model/notebook.js";
import { ErrorInfo } from "../model/output.js";
import { Selection } from "../model/selection.js";
import { NotebookSummary } from "../model/summary.js";
import { defineCommand } from "./define.js";

const CompareDiskOutput = z.object({
  path: z.string(),
  from: z.string(),
  to: z.string(),
  kind: z.enum(["notebook", "text", "binary", "tooLarge"]),
  reason: z.literal("notebookUnreadable").optional(),
  notebook: NotebookDiff.optional(),
  text: TextDiff.optional(),
  before: z.string().optional(),
  after: z.string().optional(),
});

const state = z.object({ notebook: NotebookState });

export const notebookCreate = defineCommand({
  name: "notebook.create",
  description: "Create an empty notebook file and open it. Fails if the file exists.",
  input: z.object({ path: NotebookRef }),
  output: state,
  tags: { mutating: true },
});

export const notebookOpen = defineCommand({
  name: "notebook.open",
  description:
    "Open a notebook: load its file and start its kernel. Opening an open notebook changes nothing.",
  input: z.object({ path: NotebookRef }),
  output: state,
  tags: { mutating: true, idempotent: true },
});

export const notebookGet = defineCommand({
  name: "notebook.get",
  description: "Read an open notebook's whole state. Each cell with its last execution.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({
    notebook: NotebookState,
    seq: z.number().int().nonnegative().optional(),
  }),
});

export const notebookSave = defineCommand({
  name: "notebook.save",
  description:
    "Write the notebook to its file now. With force, overwrite a file that changed on disk; without it a conflict is an error.",
  input: z.object({ notebook: NotebookRef, force: z.boolean().default(false) }),
  output: z.object({ savedAt: z.string() }),
  tags: { mutating: true },
});

export const notebookReload = defineCommand({
  name: "notebook.reload",
  description:
    "Read the notebook's file again and merge it by cell id. Same ids keep their outputs, new cells start idle, removed cells disappear.",
  input: z.object({ notebook: NotebookRef }),
  output: state,
  tags: { mutating: true },
});

export const notebookCompareDisk = defineCommand({
  name: "notebook.compareDisk",
  description:
    "Compare an open notebook with its file on disk, cell by cell. Shows what Reload from disk would take and Overwrite with mine would write. A file that does not parse is diffed as text.",
  input: z.object({ notebook: NotebookRef, content: z.boolean().default(false) }),
  output: CompareDiskOutput,
});

export const notebookClose = defineCommand({
  name: "notebook.close",
  description:
    "Close the notebook: stop its kernel and let go of its page. Its kernel stops and its realm (the page running its client cells) is detached.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({}),
  tags: { destructive: true },
});

export const notebookDelete = defineCommand({
  name: "notebook.delete",
  description:
    "Delete the file of a notebook that is not open. Close it first; nothing else in its folder is touched.",
  input: z.object({ path: NotebookRef }),
  output: z.object({}),
  tags: { destructive: true },
});

export const notebookRename = defineCommand({
  name: "notebook.rename",
  description:
    "Move a notebook's file to a new path in the workspace. Its new folders are created. An open notebook stays open under the new path, its kernel running on (its followers get notebook.moved). Fails if the new path exists.",
  input: z.object({ path: NotebookRef, to: NotebookRef }),
  output: z.object({}),
  tags: { mutating: true },
});

export const notebookSummary = defineCommand({
  name: "notebook.summary",
  description:
    "Summarize a notebook without opening or running it. Read from its cells: the title and text of its first markdown cell, one line per cell with its name and last edit, and the routes, exports, packages and env names its code declares.",
  input: z.object({ path: NotebookRef }),
  output: z.object({ summary: NotebookSummary }),
});

export const notebookRun = defineCommand({
  name: "notebook.run",
  description:
    "Run the selected cells in notebook order, one at a time. Client cells with no page attached are skipped.",
  input: z.object({
    notebook: NotebookRef,
    select: Selection,
    wait: z.boolean().default(true),
    timeoutMs: z.number().int().positive().default(30_000),
    stopOnError: z.boolean().default(true),
    params: RunParams.optional(),
  }),
  output: z.object({
    executions: z.array(Execution),
    /** `message`: why no page could run them (REALM_NOT_ATTACHED's message: the setting, or the headless failure). */
    skipped: z.array(
      z.object({
        cell: CellId,
        code: z.literal("REALM_NOT_ATTACHED"),
        message: z.string().optional(),
      }),
    ),
  }),
  tags: { mutating: true },
});

export const notebookClearOutputs = defineCommand({
  name: "notebook.clearOutputs",
  description:
    "Clear outputs and execution counts, of some cells or all. As Jupyter's Clear All Outputs: the given cells, or every cell; the kernel's state stays. A cell running or queued keeps its run.",
  input: z.object({
    notebook: NotebookRef,
    cells: z.array(CellId).optional(),
  }),
  output: z.object({ cleared: z.array(CellId) }),
  tags: { mutating: true, idempotent: true },
});

export const notebookErrors = defineCommand({
  name: "notebook.errors",
  description: "List the cells whose last run failed, with their errors.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({
    errors: z.array(z.object({ cell: CellId, execution: ExecutionId, error: ErrorInfo })),
  }),
});

export const notebookGraph = defineCommand({
  name: "notebook.graph",
  description:
    "Show what each cell defines, uses and exports. The dependency graph, from static analysis.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({
    cells: z.array(
      z.object({
        id: CellId,
        defines: z.array(z.string()),
        uses: z.array(z.string()),
        exports: z.array(z.string()),
        dependsOn: z.array(CellId),
        stale: z.boolean(),
      }),
    ),
  }),
});

export const notebookSearch = defineCommand({
  name: "notebook.search",
  description:
    "Search cell sources across an open notebook. Matches plain text or regex line by line and returns cell id, line, text and textHash.",
  input: z.object({
    notebook: NotebookRef,
    query: z.string().min(1).max(500),
    regex: z.boolean().default(false),
    caseSensitive: z.boolean().default(false),
    types: z.array(CellType).optional(),
    maxMatches: z.number().int().min(1).max(200).default(50),
  }),
  output: z.object({
    matches: z.array(
      z.object({
        cell: CellId,
        type: CellType,
        title: z.string().optional(),
        line: z.number().int().positive(),
        text: z.string(),
        textHash: z.string(),
      }),
    ),
    truncated: z.boolean(),
  }),
});

export const notebookExport = defineCommand({
  name: "notebook.export",
  description:
    "Export the notebook as HTML, Markdown, or a standalone .ts script. With app: true or format htmlApp, HTML omits code cells and chrome; format htmlCode omits outputs. Markdown and Mermaid render as static SVG in HTML with no scripts; secrets are redacted unless secrets.redactFiles is off.",
  input: z.object({
    notebook: NotebookRef,
    format: z.enum(["html", "htmlApp", "htmlCode", "ts", "markdown"]).default("html"),
    outputs: z.boolean().default(true),
    app: z.boolean().default(false),
    theme: z.enum(["light", "dark"]).optional(),
    path: z.string().optional(),
  }),
  output: z.object({
    html: z.string(),
    ts: z.string().optional(),
    markdown: z.string().optional(),
    path: z.string().optional(),
  }),
});
