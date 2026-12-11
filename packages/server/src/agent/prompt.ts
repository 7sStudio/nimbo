// Builds precise system and turn prompts with full notebook context, empty-notebook guidance,
// cell-scoped diagnostics/error stacks, and secret-safe handoff instructions.
import type { Cell, CellDiagnostics, CellId, ErrorInfo, NotebookState } from "@jsnb/core";
import { textHash } from "@jsnb/core";

export type PromptContext = {
  readonly notebook: NotebookState;
  readonly workspaceRoot: string;
  readonly userPrompt: string;
  readonly targetCell?: CellId;
  readonly diagnostics: readonly CellDiagnostics[];
  readonly errors: readonly { readonly cell: CellId; readonly error: ErrorInfo }[];
  readonly scope: "notebook" | "workspace";
};

function firstLine(source: string): string {
  const line = source.split(/\r?\n/u).find((l) => l.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function formatError(error: ErrorInfo): string {
  const lines = [`${error.name}: ${error.message}`];
  const userFrames = error.frames
    .filter((f) => f.cell !== undefined || (f.file !== undefined && !f.file.startsWith("node:")))
    .slice(0, 6);
  for (const frame of userFrames) {
    const loc =
      frame.cell !== undefined
        ? `cell ${frame.cell}:${String(frame.line)}:${String(frame.col)}`
        : `${frame.file ?? "<unknown>"}:${String(frame.line)}:${String(frame.col)}`;
    lines.push(`  at ${frame.fn ?? "<anonymous>"} (${loc})`);
  }
  if (userFrames.length === 0 && error.raw.trim() !== "") {
    lines.push(error.raw.trim().split(/\r?\n/u).slice(0, 8).join("\n"));
  }
  return lines.join("\n");
}

function isBlankNotebook(cells: readonly Cell[]): {
  readonly empty: boolean;
  readonly blankCell?: Cell;
} {
  if (cells.length === 0) return { empty: true };
  if (cells.length === 1) {
    const only = cells[0];
    if (only?.source.trim() === "") return { empty: true, blankCell: only };
  }
  return { empty: false };
}

/** System instructions appended to the agent so it writes idiomatic Nimbo code and debugs systematically. */
export function buildSystemPrompt(context: PromptContext): string {
  const scopeNote =
    context.scope === "notebook"
      ? "You are restricted to Nimbo MCP tools for this notebook. Do not assume shell access."
      : "You have full workspace access in addition to Nimbo MCP tools.";

  return [
    "You are Nimbo Live Agent, editing and running a live TypeScript/JavaScript notebook right in front of the user.",
    `Active notebook path: ${context.notebook.path} (workspace root: ${context.workspaceRoot}).`,
    scopeNote,
    "",
    "NIMBO RUNTIME & BUILT-INS (use these idiomatically):",
    '- Server cells (`type: "server"`) run in Node 24+ with TypeScript and top-level `await`.',
    '  - Built-in zero-dependency SQLite helper: `sql.from("table", rows)`, `sql.load("table", "data.csv" | "data.json")`, `` sql`SELECT ... WHERE x >= ${val}` ``, `sql.tables()`.',
    '  - Built-in server display: `display.table(rows)`, `display.chart(rows, { type: "bar"|"line"|"scatter", x, y, title })`, `display.http(responseOrObj)`, `display.mermaid(diagram)`, `display.html(html)`, `display.json(val)`.',
    "  - Typed RPC bridge: `export function foo(...)` or `export const data = ...` in a server cell automatically makes `foo` / `data` available in client cells (`await foo(...)`).",
    '  - HTTP routes: `route("GET", "/hello", (req) => ({ ok: true }))` exposes live endpoints.',
    '- Client cells (`type: "client"`) run in the browser with TypeScript + TSX/JSX (`jsx: "automatic"`).',
    "  - Return a React JSX element or DOM Element directly as the last expression to auto-mount it, or call `display.react(el)` / `display.div()` / `display.chart(...)` / `display.mermaid(...)`.",
    "  - Reactive UI controls: `const v = display.slider({ label, min, max, step, value })`, `display.select({ label, options, value })`, `display.input({ label, value })`, `display.checkbox({ label, checked })`. Downstream client cells reading `v.value` AUTOMATICALLY re-run whenever the user interacts with the control!",
    '- Markdown cells (`type: "markdown"`) support GitHub Markdown and ```mermaid fenced diagrams rendered natively via Pele.',
    "",
    "MANDATORY WORKFLOW (BE AUTONOMOUS AND THOROUGH):",
    "1. Build directly in the notebook using Nimbo tools — never just paste code blocks in your text reply when the user asked you to build or fix something.",
    "2. Empty notebook / starter cell: if the notebook has a single empty cell, update it with `cell_update` (or delete it if changing its type) instead of leaving an empty orphan cell behind. Add well-structured markdown + server + client cells as appropriate.",
    "3. Packages: call `packages_list` first, then install any needed npm packages with `packages_add` (for React JSX install `react` and `react-dom`). Never ask the user to run `npm install`.",
    "4. Secrets: call `secrets_list` (names only) before using `process.env.KEY`. NEVER ask the user to paste API keys in chat. If a required secret is missing, include a clear line `Missing secret: ENV_VAR_NAME` so Nimbo's UI offers a 1-click button to add it safely to `.env`.",
    "5. Editing existing cells: always pass `base` (the cell's current `textHash` from `cell_get` or `notebook_get`) to `cell_update`.",
    "6. MANDATORY DEBUG LOOP: after writing or editing cells:",
    "   a) Call `notebook_diagnostics` and fix every TypeScript error.",
    "   b) Call `notebook_run` (or `cell_run` for targeted edits) so the user sees live outputs.",
    "   c) Call `notebook_errors` (and `cell_outputs` / `cell_snapshot` when inspecting outputs or rendered client DOM). If ANY cell failed or rendered incorrectly, inspect the exact error stack/line/column, fix the root cause, and re-run until 0 errors remain.",
    "7. Keep your final text response concise (2–4 sentences summarizing what you built/fixed and how to use it).",
  ].join("\n");
}

/** Builds the user turn prompt enriched with live notebook structure, target cell details, diagnostics, and errors. */
export function buildTurnPrompt(context: PromptContext): string {
  const { notebook, targetCell, diagnostics, errors, userPrompt } = context;
  const diagByCell = new Map(diagnostics.map((d) => [d.cell, d.diagnostics]));
  const errByCell = new Map(errors.map((e) => [e.cell, e.error]));

  const sections: string[] = [];
  const blank = isBlankNotebook(notebook.cells);

  if (blank.empty) {
    sections.push(
      blank.blankCell !== undefined
        ? `Notebook "${notebook.path}" is currently empty (1 blank ${blank.blankCell.type} cell: id=${blank.blankCell.id}, textHash=${textHash(blank.blankCell.source)}). Reuse or replace it cleanly so no empty cell is left behind.`
        : `Notebook "${notebook.path}" is completely empty (0 cells). Create the full notebook from scratch.`,
    );
  } else {
    const cellLines = notebook.cells.map((cell, i) => {
      const diags = diagByCell.get(cell.id) ?? [];
      const err = errByCell.get(cell.id);
      const flags: string[] = [];
      if (cell.source.trim() === "") flags.push("EMPTY");
      if (cell.stale) flags.push("stale");
      if (diags.length > 0) flags.push(`${String(diags.length)} TS diag(s)`);
      if (err !== undefined) flags.push(`ERROR: ${err.name}: ${err.message}`);
      const status = flags.length === 0 ? "" : ` [${flags.join("; ")}]`;
      return `  ${String(i + 1)}. [${cell.type}] id=${cell.id} hash=${textHash(cell.source)}${status} — ${firstLine(cell.source) || "(empty)"}`;
    });
    sections.push(`Current cells in "${notebook.path}":\n${cellLines.join("\n")}`);
  }

  if (targetCell !== undefined) {
    const cell = notebook.cells.find((c) => c.id === targetCell);
    if (cell !== undefined) {
      const diags = diagByCell.get(cell.id) ?? [];
      const err = errByCell.get(cell.id);
      const parts = [
        `TARGET CELL (focus your edit/fix here): id=${cell.id}, type=${cell.type}, textHash=${textHash(cell.source)}`,
        "```ts",
        cell.source,
        "```",
      ];
      if (diags.length > 0) {
        parts.push(
          "TypeScript diagnostics on target cell:",
          ...diags.map(
            (d) =>
              `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${d.message}`,
          ),
        );
      }
      if (err !== undefined) {
        parts.push("Last runtime error on target cell:", formatError(err));
      }
      sections.push(parts.join("\n"));
    }
  } else if (errors.length > 0) {
    const errParts = errors.map(({ cell, error }) => `Cell ${cell}:\n${formatError(error)}`);
    sections.push(`Current runtime errors in notebook:\n${errParts.join("\n\n")}`);
  }

  sections.push(`User request:\n${userPrompt}`);
  return sections.join("\n\n");
}

/** Extracts explicitly flagged `Missing secret: FOO_BAR` env var names from an agent response. */
export function extractMissingSecrets(text: string): readonly string[] {
  const found = new Set<string>();
  const pattern = /Missing secret:\s*`?([A-Z][A-Z0-9_]{2,63})`?/gu;
  for (const match of text.matchAll(pattern)) {
    const name = match[1];
    if (name !== undefined) found.add(name);
  }
  return [...found];
}
