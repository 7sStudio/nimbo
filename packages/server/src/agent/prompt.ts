// Builds precise system and turn prompts with full notebook context, empty-notebook guidance,
// cell-scoped diagnostics/error stacks, CLI fallback instructions, prior-turn carryover, and secret-safe handoff.
import type {
  AgentAccess,
  AgentMode,
  AgentProviderId,
  AgentSelection,
  AgentTurn,
  Cell,
  CellDiagnostics,
  CellId,
  ErrorInfo,
  NotebookState,
} from "@jsnb/core";
import { cellName, textHash } from "@jsnb/core";

import { isReadOnly } from "./cliDriver.js";
import type { HydratedMention } from "./mentions.js";

export type PromptContext = {
  readonly notebook: NotebookState;
  readonly workspaceRoot: string;
  readonly userPrompt: string;
  readonly targetCell?: CellId;
  readonly selection?: AgentSelection;
  readonly mode?: AgentMode;
  readonly diagnostics: readonly CellDiagnostics[];
  readonly errors: readonly { readonly cell: CellId; readonly error: ErrorInfo }[];
  readonly access: AgentAccess;
  readonly provider?: AgentProviderId;
  readonly cliCommand?: string;
  /** Prior completed turns carried over when switching providers (`agent.onProviderSwitch: "carryContext"`). */
  readonly priorTurns?: readonly AgentTurn[];
  /** Hydrated user `@cell`, `@variable`, `@file`, and `@errors` mentions attached to this turn. */
  readonly mentions?: readonly HydratedMention[];
  /** Agent-level secret redactor applied to notebook sources, diagnostics, errors, and carried turns. */
  readonly redact?: (text: string) => string;
};

function firstLine(source: string): string {
  const line = source.split(/\r?\n/u).find((l) => l.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function formatError(error: ErrorInfo, redact: (text: string) => string): string {
  const lines = [`${redact(error.name)}: ${redact(error.message)}`];
  const userFrames = error.frames
    .filter((f) => f.cell !== undefined || (f.file !== undefined && !f.file.startsWith("node:")))
    .slice(0, 6);
  for (const frame of userFrames) {
    const loc =
      frame.cell !== undefined
        ? `cell ${frame.cell}:${String(frame.line)}:${String(frame.col)}`
        : `${redact(frame.file ?? "<unknown>")}:${String(frame.line)}:${String(frame.col)}`;
    lines.push(`  at ${redact(frame.fn ?? "<anonymous>")} (${loc})`);
  }
  if (userFrames.length === 0 && error.raw.trim() !== "") {
    lines.push(redact(error.raw.trim().split(/\r?\n/u).slice(0, 8).join("\n")));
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

function cliFallbackSection(context: PromptContext): readonly string[] {
  const cli = context.cliCommand;
  if (cli === undefined || cli === "") return [];
  const nb = JSON.stringify(context.notebook.path);
  const agentFlag = context.provider === undefined ? "" : ` --agent ${context.provider}`;
  return [
    "",
    "HOW TO EDIT THE LIVE NOTEBOOK:",
    "- If Nimbo MCP tools (`cell_add`, `cell_patch`, `cell_update`, `notebook_search`, `kernel_scope`, `notebook_run`, `notebook_diagnostics`, `notebook_errors`, `packages_add`, etc.) are available in your tool list, call them directly.",
    `- If Nimbo MCP tools are NOT attached in this session, drive the running Nimbo daemon directly via your shell tool using \`${cli}\`:`,
    `  - Add & run a cell (pipe multiline code via \`--source -\` so newlines and leading dashes are never mangled):`,
    `    \`${cli}${agentFlag} cell add -n ${nb} --type server --run --source - <<'EOF'\nexport function add(a: number, b: number) {\n  return a + b;\n}\nadd(2, 3)\nEOF\``,
    `  - Update an existing cell: \`${cli}${agentFlag} cell update -n ${nb} --cell <id> --base <hash> --source - <<'EOF'\n...\nEOF\``,
    `  - Run cells: \`${cli}${agentFlag} run -n ${nb} --all\` or \`${cli}${agentFlag} cell run -n ${nb} --cell <id>\``,
    `  - Check TS errors & runtime errors: \`${cli} check -n ${nb}\` and \`${cli} errors -n ${nb}\``,
    `  - Install packages: \`${cli} add <pkg...>\` and list cells: \`${cli} ls -n ${nb}\``,
    `  - Earlier versions: \`${cli} history list -n ${nb}\` and \`${cli}${agentFlag} history restore -n ${nb} --version <id>\``,
    "- Do NOT edit the `.nimbo.ts` file directly with raw file-write tools unless you also reload it—using Nimbo MCP tools or the `nimbo` CLI updates the live browser tab and runs cells immediately.",
  ];
}

function selectionDirectiveSection(mode: AgentMode, hasSelection: boolean): readonly string[] {
  if (!hasSelection) return [];
  if (mode === "agent") {
    return [
      "",
      "SELECTION FOCUS:",
      "- The user highlighted a specific code range (see `SELECTED CODE RANGE` in the turn prompt). Edit strictly within the selected range (prefer `cell_patch` with `base` for surgical edits) unless wider changes are necessary to keep the cell valid or satisfy the request.",
    ];
  }
  return [
    "",
    "SELECTION FOCUS:",
    "- The user highlighted a specific code range (see `SELECTED CODE RANGE` in the turn prompt). Focus your analysis primarily on that selected range.",
  ];
}

function modeWorkflowSection(mode: AgentMode, access: AgentAccess): readonly string[] {
  if (mode !== "agent" && access === "full") {
    return [
      "",
      mode === "ask" ? "OPERATING MODE: ASK (FULL ACCESS):" : "OPERATING MODE: PLAN (FULL ACCESS):",
      mode === "ask"
        ? "- Answer the question. Edit or run cells, files or commands whenever that is what the user asks for or what the answer takes."
        : "- Reply with a concise, numbered plan, running and trying whatever makes it a better one. Leave the plan's own changes for the user to approve.",
    ];
  }
  if (mode === "ask") {
    return [
      "",
      "OPERATING MODE: ASK (STRICTLY READ-ONLY):",
      "- You are in Ask mode for read-only analysis and Q&A.",
      "- NEVER create, edit, delete, move, format, or run notebook cells, and never modify workspace files, packages, secrets, or settings.",
      "- Use only read-only inspection (`notebook_search`, `kernel_scope`, `notebook_diagnostics`, etc.) when needed, and answer the user's question clearly and concisely (referencing cell IDs like `c_...` and line numbers when helpful).",
    ];
  }
  if (mode === "plan") {
    return [
      "",
      "OPERATING MODE: PLAN (READ-ONLY PLANNING):",
      "- You are in Plan mode. Inspect the notebook (`notebook_search`, `kernel_scope`, `notebook_diagnostics`, `notebook_errors`) and relevant workspace context without mutating anything.",
      "- NEVER create, edit, delete, move, format, or run notebook cells, and never modify workspace files, packages, secrets, or settings until the user approves the plan.",
      "- Reply with a concise, numbered step-by-step plan specifying which existing cells (by cell # / ID) or new cells will be updated/added, any packages or secrets needed, and how you will verify the result.",
    ];
  }
  return [
    "",
    "MANDATORY WORKFLOW (BE AUTONOMOUS AND THOROUGH):",
    "1. Build directly in the notebook using Nimbo tools (MCP or CLI) — never just paste code blocks in your text reply when the user asked you to build or fix something.",
    "2. Empty notebook / starter cell: if the notebook has a single empty cell, update it (or delete it if changing its type) instead of leaving an empty orphan cell behind. Add well-structured markdown + server + client cells as appropriate.",
    "3. Packages: list installed packages first, then install any needed npm packages (for React JSX install `react`, `react-dom`, and `@types/react`). Never ask the user to run `npm install`.",
    "4. Secrets: check secret names before using `env.KEY`. NEVER ask the user to paste API keys in chat. If a required secret is missing, include a clear line `Missing secret: ENV_VAR_NAME` so Nimbo's UI offers a 1-click button to add it safely to `.env`.",
    "5. Editing existing cells: prefer `cell_patch` for surgical or selection edits on larger cells (and `cell_update` for full rewrites), always passing `base` (the cell's current `textHash`).",
    "   Earlier code (a deleted cell, the notebook before a change): find it with `history_list` and bring it back with `history_restore`; never rewrite it from memory.",
    "6. MANDATORY DEBUG LOOP: after writing or editing cells:",
    "   a) Check TypeScript diagnostics (`notebook_diagnostics` / `nimbo check`) and fix every error.",
    "   b) Run the cells so the user sees live outputs immediately.",
    "   c) Check runtime errors (`notebook_errors` / `nimbo errors`), outputs/DOM snapshot, `kernel_scope` (live runtime bindings), or `notebook_search` (cross-cell search) when relevant. If ANY cell failed, inspect the exact error stack/line/column, fix the root cause, and re-run until 0 errors remain.",
    "7. REPLY LENGTH:",
    "   - The user watches every cell change and output on the canvas, and the chat lists the cells you changed. Never repeat code, outputs, or a list of what you edited.",
    '   - After an edit or a run, reply with ONE short sentence (under 20 words) and only if it adds something the canvas does not show; otherwise reply just "Done."',
    "   - Say more only when the user asks a question or for an explanation, or when you could not do what was asked or need a decision: then say so in a few plain sentences.",
    "   - No headings, no bullet lists of changes, no summary, no offers of next steps.",
  ];
}

/** System instructions appended to the agent so it writes idiomatic Nimbo code and debugs systematically. */
export function buildSystemPrompt(context: PromptContext): string {
  const mode: AgentMode = context.mode ?? "agent";
  const scopeNote =
    context.access === "notebook"
      ? "Focus strictly on this notebook and its workspace dependencies."
      : context.access === "workspace"
        ? "You may also read and edit the workspace's files."
        : "You have full access: files, commands and every Nimbo tool, without asking.";

  return [
    "You are Nimbo Live Agent, running live inside the Nimbo notebook app right in front of the user.",
    "The user already sees every cell edit, code diff, and execution result live on the notebook canvas as you work.",
    `Active notebook path: ${context.notebook.path} (workspace root: ${context.workspaceRoot}).`,
    scopeNote,
    ...(isReadOnly(context.access, mode) ? [] : cliFallbackSection(context)),
    ...selectionDirectiveSection(mode, context.selection !== undefined),
    "",
    "NIMBO RUNTIME & BUILT-INS (use these idiomatically):",
    '- Server cells (`type: "server"`) run in Node 24+ with TypeScript and top-level `await`.',
    '  - Built-in zero-dependency SQLite helper: `sql.from("table", rows)`, `sql.load("table", "data.csv" | "data.json")`, `` sql`SELECT ... WHERE x >= ${val}` ``, `sql.tables()`.',
    '  - Built-in server display: `display.table(rows)`, `display.chart(rows, { type: "bar"|"line"|"scatter", x, y, title })`, `display.http(responseOrObj)`, `display.mermaid(diagram)`, `display.html(html)`, `display.json(val)`.',
    "  - Typed RPC bridge: `export function foo(...)` or `export const data = ...` in a server cell automatically makes `foo` / `data` available in client cells (`await foo(...)`).",
    '  - HTTP routes: `route("GET /hello", (req) => ({ ok: true }))` exposes live endpoints.',
    '- Client cells (`type: "client"`) run in the browser with TypeScript + TSX/JSX (`jsx: "automatic"`).',
    "  - Return a React JSX element or DOM Element directly as the last expression to auto-mount it, or call `display.react(el)` / `display.div()` / `display.chart(...)` / `display.mermaid(...)`.",
    "  - Reactive UI controls: `const v = display.slider({ label, min, max, step, value })`, `display.select({ label, options, value })`, `display.input({ label, value })`, `display.checkbox({ label, checked })`. Downstream client cells reading `v.value` AUTOMATICALLY re-run whenever the user interacts with the control!",
    '- Markdown cells (`type: "markdown"`) support GitHub Markdown and ```mermaid fenced diagrams rendered natively via Pele.',
    ...modeWorkflowSection(mode, context.access),
  ].join("\n");
}

function formatPriorTurns(
  turns: readonly AgentTurn[],
  redact: (text: string) => string,
): string | null {
  const usable = turns.filter(
    (t) =>
      t.prompt.trim() !== "" &&
      (t.text.trim() !== "" || t.error !== undefined || t.steps.length > 0),
  );
  if (usable.length === 0) return null;
  const recent = usable.slice(-8);
  const lines = recent.map((t, idx) => {
    const parts = [`Turn ${String(idx + 1)} (${t.provider}) — User: ${redact(t.prompt)}`];
    if (t.steps.length > 0) {
      parts.push(
        `  Actions: ${t.steps
          .map((s) => redact(s.summary))
          .slice(0, 6)
          .join("; ")}`,
      );
    }
    if (t.text.trim() !== "") {
      const redacted = redact(t.text);
      const clipped = redacted.length > 600 ? `${redacted.slice(0, 597)}...` : redacted;
      parts.push(`  Assistant: ${clipped}`);
    } else if (t.error !== undefined) {
      parts.push(`  Outcome: failed (${redact(t.error)})`);
    }
    return parts.join("\n");
  });
  return `Prior conversation in this notebook (carried over from previous session/provider):\n${lines.join("\n")}`;
}

const maxFullSelectionCellLines = 200;
const selectionContextWindow = 25;

function formatSelectionSection(
  selection: AgentSelection,
  notebook: NotebookState,
  diagByCell: ReadonlyMap<CellId, CellDiagnostics["diagnostics"]>,
  errByCell: ReadonlyMap<CellId, ErrorInfo>,
  redact: (text: string) => string,
): string {
  const lineRange =
    selection.startLine === selection.endLine
      ? `L${String(selection.startLine)}`
      : `L${String(selection.startLine)}–L${String(selection.endLine)}`;
  const idx = notebook.cells.findIndex((c) => c.id === selection.cell);
  const cell = idx >= 0 ? notebook.cells[idx] : undefined;

  if (cell === undefined) {
    return [
      "SELECTED CODE RANGE:",
      `Cell id=${selection.cell}`,
      `Lines: ${lineRange}`,
      "```ts",
      redact(selection.text),
      "```",
    ].join("\n");
  }

  const fence = cell.type === "markdown" ? "md" : "ts";
  const title = redact(cellName(cell, undefined, []));
  const sourceLines = redact(cell.source).split(/\r?\n/u);
  const totalLines = sourceLines.length;
  const winStart =
    totalLines > maxFullSelectionCellLines
      ? Math.max(1, selection.startLine - selectionContextWindow)
      : 1;
  const winEnd =
    totalLines > maxFullSelectionCellLines
      ? Math.min(totalLines, selection.endLine + selectionContextWindow)
      : totalLines;
  const numberedSource = sourceLines
    .slice(winStart - 1, winEnd)
    .map((line, offset) => `${String(winStart + offset)} | ${line}`)
    .join("\n");
  const sourceLabel =
    totalLines > maxFullSelectionCellLines
      ? `Cell source (lines ${String(winStart)}–${String(winEnd)} of ${String(totalLines)}):`
      : `Cell source (lines 1–${String(totalLines)}):`;

  const parts = [
    "SELECTED CODE RANGE:",
    `Cell #${String(idx + 1)} (id=${cell.id}, type=${cell.type}, title=${JSON.stringify(title)}, textHash=${textHash(cell.source)})`,
    `Lines: ${lineRange}`,
    "Selected snippet:",
    `\`\`\`${fence}`,
    redact(selection.text),
    "```",
    sourceLabel,
    `\`\`\`${fence}`,
    numberedSource,
    "```",
  ];

  const diags = diagByCell.get(cell.id) ?? [];
  if (diags.length > 0) {
    parts.push(
      "TypeScript diagnostics on selected cell:",
      ...diags.map(
        (d) =>
          `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${redact(d.message)}`,
      ),
    );
  }
  const err = errByCell.get(cell.id);
  if (err !== undefined) {
    parts.push("Last runtime error on selected cell:", formatError(err, redact));
  }
  return parts.join("\n");
}

/** Builds the user turn prompt enriched with live notebook structure, selection/target cell details, diagnostics, errors, and carried context. */
export function buildTurnPrompt(context: PromptContext): string {
  const { notebook, targetCell, selection, diagnostics, errors, userPrompt, priorTurns } = context;
  const redact = context.redact ?? ((text: string) => text);
  const diagByCell = new Map(diagnostics.map((d) => [d.cell, d.diagnostics]));
  const errByCell = new Map(errors.map((e) => [e.cell, e.error]));

  const sections: string[] = [];

  if (priorTurns !== undefined && priorTurns.length > 0) {
    const carried = formatPriorTurns(priorTurns, redact);
    if (carried !== null) sections.push(carried);
  }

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
      if (err !== undefined) flags.push(`ERROR: ${redact(err.name)}: ${redact(err.message)}`);
      const status = flags.length === 0 ? "" : ` [${flags.join("; ")}]`;
      return `  ${String(i + 1)}. [${cell.type}] id=${cell.id} hash=${textHash(cell.source)}${status} — ${firstLine(redact(cell.source)) || "(empty)"}`;
    });
    sections.push(`Current cells in "${notebook.path}":\n${cellLines.join("\n")}`);
  }

  if (selection !== undefined) {
    sections.push(formatSelectionSection(selection, notebook, diagByCell, errByCell, redact));
  }

  if (targetCell !== undefined && targetCell !== selection?.cell) {
    const cell = notebook.cells.find((c) => c.id === targetCell);
    if (cell !== undefined) {
      const diags = diagByCell.get(cell.id) ?? [];
      const err = errByCell.get(cell.id);
      const fence = cell.type === "markdown" ? "md" : "ts";
      const parts = [
        `TARGET CELL (focus your edit/fix here): id=${cell.id}, type=${cell.type}, textHash=${textHash(cell.source)}`,
        `\`\`\`${fence}`,
        redact(cell.source),
        "```",
      ];
      if (diags.length > 0) {
        parts.push(
          "TypeScript diagnostics on target cell:",
          ...diags.map(
            (d) =>
              `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${redact(d.message)}`,
          ),
        );
      }
      if (err !== undefined) {
        parts.push("Last runtime error on target cell:", formatError(err, redact));
      }
      sections.push(parts.join("\n"));
    }
  } else if (targetCell === undefined && selection === undefined && errors.length > 0) {
    const errParts = errors.map(
      ({ cell, error }) => `Cell ${cell}:\n${formatError(error, redact)}`,
    );
    sections.push(`Current runtime errors in notebook:\n${errParts.join("\n\n")}`);
  }

  if (context.mentions !== undefined && context.mentions.length > 0) {
    const blocks = context.mentions.map((m) => `### ${redact(m.label)}\n${redact(m.content)}`);
    sections.push(`Referenced context (from user @mentions):\n${blocks.join("\n\n")}`);
  }

  sections.push(`User request:\n${redact(userPrompt)}`);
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
