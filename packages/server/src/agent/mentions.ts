// Safe hydration of user `@cell`, `@variable`, `@file`, and `@errors` mentions into prompt context.
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type {
  AgentMention,
  Binding,
  BindingValue,
  CellDiagnostics,
  CellId,
  ErrorInfo,
  Execution,
  NotebookState,
} from "@jsnb/core";
import { cellName, textHash } from "@jsnb/core";

import type { Session } from "../notebook/session/session.js";

const maxFileBytes = 8_192;
const maxOutputChars = 1_800;
const maxVariableReprChars = 1_500;

export type HydratedMention = {
  readonly label: string;
  readonly content: string;
};

const blockedDirNames = new Set([".git", ".ssh", ".aws", ".gnupg", ".nimbo"]);
const blockedFilePatterns: readonly RegExp[] = [
  /^\.env($|\.)/iu,
  /\.(pem|key|p12|pfx|jks|keystore)$/iu,
  /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.pub)?$/iu,
  /^\.(npmrc|netrc|pypirc|git-credentials|htpasswd)$/iu,
  /^secrets?\.(json|ya?ml|toml|env|txt)$/iu,
];

/** Returns true when a workspace-relative path points at `.env`, credentials, keys, or Nimbo internals. */
export function isSecretFilePath(relPath: string): boolean {
  const segments = relPath.split(/[/\\]+/u).filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) return true;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] ?? "";
    const lower = seg.toLowerCase();
    if (blockedDirNames.has(lower)) return true;
    if (i === segments.length - 1 && blockedFilePatterns.some((re) => re.test(seg))) {
      return true;
    }
  }
  return false;
}

export type SafeFileRead =
  | {
      readonly ok: true;
      readonly path: string;
      readonly content: string;
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly reason: string };

/** Safely reads up to 8 KB of a workspace-relative text file, rejecting traversal, symlink escapes, and secret files. */
export async function readWorkspaceFileSafe(
  workspaceRoot: string,
  rawPath: string,
  redact: (text: string) => string = (text) => text,
): Promise<SafeFileRead> {
  const trimmed = rawPath.trim();
  if (trimmed === "" || trimmed.includes("\0")) {
    return { ok: false, reason: "invalid file path" };
  }
  if (
    isAbsolute(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-zA-Z]:/u.test(trimmed)
  ) {
    return { ok: false, reason: "absolute paths are not allowed" };
  }
  const rawSegments = trimmed.split(/[/\\]+/u);
  if (rawSegments.some((seg) => seg === "..")) {
    return { ok: false, reason: "path traversal ('..') is not allowed" };
  }
  if (isSecretFilePath(trimmed)) {
    return { ok: false, reason: "reading secret or environment files is not allowed" };
  }

  let rootReal: string;
  try {
    rootReal = await realpath(workspaceRoot);
  } catch {
    return { ok: false, reason: "workspace root is unavailable" };
  }

  const candidate = resolve(rootReal, trimmed);
  const relCandidate = relative(rootReal, candidate);
  if (relCandidate === "" || relCandidate.startsWith("..") || isAbsolute(relCandidate)) {
    return { ok: false, reason: "path escapes workspace root" };
  }

  let targetReal: string;
  try {
    targetReal = await realpath(candidate);
  } catch {
    return { ok: false, reason: "file not found" };
  }

  const relReal = relative(rootReal, targetReal);
  if (relReal === "" || relReal.startsWith("..") || isAbsolute(relReal)) {
    return { ok: false, reason: "symlink escapes workspace root" };
  }
  if (isSecretFilePath(relReal)) {
    return { ok: false, reason: "reading secret or environment files is not allowed" };
  }

  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(targetReal);
  } catch {
    return { ok: false, reason: "file not accessible" };
  }
  if (!info.isFile()) {
    return { ok: false, reason: "path is not a regular file" };
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(targetReal, "r");
    const buf = Buffer.alloc(maxFileBytes + 1);
    const { bytesRead } = await handle.read(buf, 0, maxFileBytes + 1, 0);
    const truncated = bytesRead > maxFileBytes;
    const slice = buf.subarray(0, truncated ? maxFileBytes : bytesRead);
    if (slice.includes(0)) {
      return { ok: false, reason: "binary file cannot be attached" };
    }
    const text = redact(slice.toString("utf8"));
    return { ok: true, path: relReal.replace(/\\/gu, "/"), content: text, truncated };
  } catch {
    return { ok: false, reason: "could not read file" };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}... [truncated]` : text;
}

function summarizeOutputs(execution: Execution | null, redact: (text: string) => string): string {
  if (execution === null || execution.outputs.length === 0) return "";
  const lines: string[] = [];
  for (const output of execution.outputs.slice(0, 6)) {
    if (output.kind === "stream") {
      lines.push(`  [${output.stream}] ${clip(redact(output.text).trim(), 400)}`);
    } else if (output.kind === "value") {
      lines.push(`  [value] ${clip(redact(output.repr), 600)}`);
    } else if (output.kind === "display") {
      lines.push(`  [display:${output.mime}] ${clip(redact(output.data), 300)}`);
    } else if (output.kind === "dom") {
      lines.push(`  [dom] ${clip(redact(output.text), 300)}`);
    } else if (output.kind === "error") {
      lines.push(`  [error] ${redact(output.error.name)}: ${redact(output.error.message)}`);
    } else {
      lines.push(`  [${output.kind}]`);
    }
  }
  return clip(lines.join("\n"), maxOutputChars);
}

function formatErrorBrief(error: ErrorInfo, redact: (text: string) => string): string {
  const lines = [`${redact(error.name)}: ${redact(error.message)}`];
  for (const frame of error.frames.slice(0, 4)) {
    const loc =
      frame.cell !== undefined
        ? `cell ${frame.cell}:${String(frame.line)}:${String(frame.col)}`
        : `${redact(frame.file ?? "<unknown>")}:${String(frame.line)}:${String(frame.col)}`;
    lines.push(`  at ${redact(frame.fn ?? "<anonymous>")} (${loc})`);
  }
  if (error.frames.length === 0 && error.raw.trim() !== "") {
    lines.push(redact(error.raw.trim().split(/\r?\n/u).slice(0, 6).join("\n")));
  }
  return lines.join("\n");
}

function summarizeJsonSchema(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    if (first !== null && typeof first === "object" && !Array.isArray(first)) {
      const keys = Object.keys(first).slice(0, 12).join(", ");
      return `Array(${String(value.length)}) of objects with keys: [${keys}]`;
    }
    return `Array(${String(value.length)})`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).slice(0, 12);
    const fields = entries.map(
      ([k, v]) => `${k}: ${Array.isArray(v) ? "array" : v === null ? "null" : typeof v}`,
    );
    return `Object { ${fields.join(", ")} }`;
  }
  return typeof value;
}

async function hydrateVariable(
  name: string,
  session: Session,
  redact: (text: string) => string,
): Promise<HydratedMention> {
  const kernelState = session.kernelStatus().state;
  const serverRunning = kernelState === "idle" || kernelState === "busy";
  let found: { readonly realm: "server" | "client"; readonly binding: Binding } | undefined;

  if (serverRunning) {
    const serverScope = await session.scope("server").catch(() => []);
    const match = serverScope.find((b) => b.name === name);
    if (match !== undefined) found = { realm: "server", binding: match };
  }
  if (found === undefined && session.realmAttached()) {
    const clientScope = await session.scope("client").catch(() => []);
    const match = clientScope.find((b) => b.name === name);
    if (match !== undefined) found = { realm: "client", binding: match };
  }

  if (found === undefined) {
    return {
      label: `@variable ${name}`,
      content: serverRunning
        ? `Variable "${name}" is not currently defined in the live notebook scope.`
        : `Kernel is not running (${kernelState}); live value of "${name}" is unavailable.`,
    };
  }

  let detailed: BindingValue | undefined;
  try {
    const bindings = await session.bindings(found.binding.definedBy);
    detailed = bindings.find((b) => b.name === name);
  } catch {
    detailed = undefined;
  }

  const lines = [
    `Variable: ${name} (${found.binding.kind}, ${found.realm} realm, defined in ${found.binding.definedBy}${found.binding.exported ? ", exported" : ""})`,
  ];
  if (detailed !== undefined) {
    lines.push(`Shape: ${summarizeJsonSchema(detailed.json)}`);
    lines.push(`Preview: ${clip(redact(detailed.repr), maxVariableReprChars)}`);
  } else {
    lines.push(`Preview: ${clip(redact(found.binding.preview), maxVariableReprChars)}`);
  }
  return { label: `@variable ${name}`, content: lines.join("\n") };
}

function numberLines(source: string): { readonly lineCount: number; readonly numbered: string } {
  const lines = source.split(/\r?\n/u);
  return {
    lineCount: lines.length,
    numbered: lines.map((line, i) => `${String(i + 1)} | ${line}`).join("\n"),
  };
}

/** Hydrates `@cell`, `@variable`, `@file`, and `@errors` mentions into prompt-ready context blocks. */
export async function hydrateMentions(options: {
  readonly mentions: readonly AgentMention[];
  readonly session: Session;
  readonly notebook: NotebookState;
  readonly diagnostics: readonly CellDiagnostics[];
  readonly errors: readonly { readonly cell: CellId; readonly error: ErrorInfo }[];
  readonly workspaceRoot: string;
  readonly redact: (text: string) => string;
}): Promise<readonly HydratedMention[]> {
  if (options.mentions.length === 0) return [];
  const diagByCell = new Map(options.diagnostics.map((d) => [d.cell, d.diagnostics]));
  const errByCell = new Map(options.errors.map((e) => [e.cell, e.error]));
  const seen = new Set<string>();
  const hydrated: HydratedMention[] = [];

  for (const mention of options.mentions) {
    const key =
      mention.kind === "cell"
        ? `cell:${mention.cell}`
        : mention.kind === "variable"
          ? `variable:${mention.name}`
          : mention.kind === "errors"
            ? "errors"
            : `file:${mention.path}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (mention.kind === "errors") {
      const blocks: string[] = [];
      const covered = new Set<CellId>();
      for (let i = 0; i < options.notebook.cells.length; i += 1) {
        const cell = options.notebook.cells[i];
        if (cell === undefined) continue;
        const diags = diagByCell.get(cell.id) ?? [];
        const err = errByCell.get(cell.id);
        if (diags.length === 0 && err === undefined) continue;
        covered.add(cell.id);
        const title = options.redact(cellName(cell, undefined, []));
        const cellParts = [
          `Cell #${String(i + 1)} (id=${cell.id}, type=${cell.type}, title=${JSON.stringify(title)}, status=${cell.status}):`,
        ];
        if (diags.length > 0) {
          cellParts.push(
            "TypeScript diagnostics:",
            ...diags.map(
              (d) =>
                `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${options.redact(d.message)}`,
            ),
          );
        }
        if (err !== undefined) {
          cellParts.push("Runtime error:", formatErrorBrief(err, options.redact));
        }
        blocks.push(cellParts.join("\n"));
      }
      for (const { cell, error } of options.errors) {
        if (covered.has(cell)) continue;
        covered.add(cell);
        blocks.push(`Cell ${cell}:\nRuntime error:\n${formatErrorBrief(error, options.redact)}`);
      }
      for (const { cell, diagnostics } of options.diagnostics) {
        if (covered.has(cell) || diagnostics.length === 0) continue;
        blocks.push(
          [
            `Cell ${cell}:`,
            "TypeScript diagnostics:",
            ...diagnostics.map(
              (d) =>
                `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${options.redact(d.message)}`,
            ),
          ].join("\n"),
        );
      }
      hydrated.push({
        label: "@errors",
        content:
          blocks.length === 0
            ? "No current errors or TypeScript diagnostics in this notebook."
            : blocks.join("\n\n"),
      });
      continue;
    }

    if (mention.kind === "cell") {
      const idx = options.notebook.cells.findIndex((c) => c.id === mention.cell);
      const cell = idx >= 0 ? options.notebook.cells[idx] : undefined;
      if (cell === undefined) {
        hydrated.push({
          label: `@cell ${mention.cell}`,
          content: `Cell ${mention.cell} was not found in the notebook.`,
        });
        continue;
      }
      const title = options.redact(cellName(cell, undefined, []));
      const { lineCount, numbered } = numberLines(options.redact(cell.source));
      const fence = cell.type === "markdown" ? "md" : "ts";
      const parts = [
        `Cell #${String(idx + 1)} (id=${cell.id}, type=${cell.type}, title=${JSON.stringify(title)}, textHash=${textHash(cell.source)}, status=${cell.status}, lines=1..${String(lineCount)}):`,
        `\`\`\`${fence}`,
        numbered,
        "```",
      ];
      const diags = diagByCell.get(cell.id) ?? [];
      if (diags.length > 0) {
        parts.push(
          "TypeScript diagnostics:",
          ...diags.map(
            (d) =>
              `  - line ${String(d.range.start.line + 1)}, col ${String(d.range.start.character + 1)} [${d.severity}]: ${options.redact(d.message)}`,
          ),
        );
      }
      const err = errByCell.get(cell.id);
      if (err !== undefined) {
        parts.push("Last runtime error:", formatErrorBrief(err, options.redact));
      }
      const exec = (() => {
        try {
          return options.session.outputs(cell.id);
        } catch {
          return null;
        }
      })();
      const outSummary = summarizeOutputs(exec, options.redact);
      if (outSummary !== "") {
        parts.push("Last runtime outputs:", outSummary);
      }
      hydrated.push({ label: `@cell ${cell.id}`, content: parts.join("\n") });
      continue;
    }

    if (mention.kind === "variable") {
      hydrated.push(await hydrateVariable(mention.name, options.session, options.redact));
      continue;
    }

    const fileRes = await readWorkspaceFileSafe(
      options.workspaceRoot,
      mention.path,
      options.redact,
    );
    if (!fileRes.ok) {
      hydrated.push({
        label: `@file ${mention.path}`,
        content: `File "${mention.path}" could not be attached: ${fileRes.reason}.`,
      });
    } else {
      hydrated.push({
        label: `@file ${fileRes.path}`,
        content: [
          `File: ${fileRes.path}${fileRes.truncated ? " (truncated to 8 KB)" : ""}`,
          "```",
          fileRes.content,
          "```",
        ].join("\n"),
      });
    }
  }

  return hydrated;
}
