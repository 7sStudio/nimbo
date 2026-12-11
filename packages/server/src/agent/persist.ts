// Atomic, symlink-safe, secret-redacted persistence of per-notebook agent chat state under `.nimbo/state/`.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { AgentNotebookState, AgentStep, AgentTurn } from "@jsnb/core";
import { AgentNotebookState as AgentNotebookStateSchema, emptyAgentState } from "@jsnb/core";

import { isSymlink, writeFileAtomically } from "./atomicFile.js";

const maxPersistedTurns = 30;

/** Path of the persisted agent chat state file for `notebook` inside `<workspaceRoot>/.nimbo/state/`. */
export function agentStateFile(workspaceRoot: string, notebook: string): string {
  const digest = createHash("sha256").update(notebook).digest("hex").slice(0, 16);
  return join(workspaceRoot, ".nimbo", "state", `agent-${digest}.json`);
}

function redactStep(step: AgentStep, redact: (text: string) => string): AgentStep {
  return {
    ...step,
    summary: redact(step.summary),
    ...(step.detail === undefined ? {} : { detail: redact(step.detail) }),
  };
}

function redactTurn(turn: AgentTurn, redact: (text: string) => string): AgentTurn {
  const status = turn.status === "running" ? "cancelled" : turn.status;
  return {
    ...turn,
    prompt: redact(turn.prompt),
    status,
    steps: turn.steps.map((step) => redactStep(step, redact)),
    text: redact(turn.text),
    ...(turn.error === undefined ? {} : { error: redact(turn.error) }),
  };
}

function isSymlinkSync(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Loads persisted agent chat state for a notebook synchronously (returning null if absent, symlink, or invalid). */
export function loadPersistedAgentStateSync(
  workspaceRoot: string,
  notebook: string,
): AgentNotebookState | null {
  const nimboDir = join(workspaceRoot, ".nimbo");
  const stateDir = join(nimboDir, "state");
  const filePath = agentStateFile(workspaceRoot, notebook);
  if (isSymlinkSync(nimboDir) || isSymlinkSync(stateDir) || isSymlinkSync(filePath)) {
    return null;
  }
  let text: string;
  try {
    const stats = lstatSync(filePath);
    if (!stats.isFile()) return null;
    text = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = AgentNotebookStateSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const turns = parsed.data.turns
      .slice(-maxPersistedTurns)
      .map((turn) =>
        turn.status === "running" ? { ...turn, status: "cancelled" as const } : turn,
      );
    return {
      running: false,
      activeRunId: null,
      activeCell: null,
      sessionId: parsed.data.sessionId,
      sessionProvider: parsed.data.sessionProvider,
      turns,
    };
  } catch {
    return null;
  }
}

/** Saves redacted, quiescent agent state atomically under `.nimbo/state/agent-<hash>.json`, refusing symlinks. */
export async function savePersistedAgentState(
  workspaceRoot: string,
  notebook: string,
  state: AgentNotebookState,
  redact: (text: string) => string,
): Promise<void> {
  const nimboDir = join(workspaceRoot, ".nimbo");
  const stateDir = join(nimboDir, "state");
  const filePath = agentStateFile(workspaceRoot, notebook);
  if ((await isSymlink(nimboDir)) || (await isSymlink(stateDir)) || (await isSymlink(filePath))) {
    return;
  }

  const turns = state.turns.slice(-maxPersistedTurns).map((turn) => redactTurn(turn, redact));
  if (turns.length === 0 && state.sessionId === null) {
    await deletePersistedAgentState(workspaceRoot, notebook);
    return;
  }

  const stored: AgentNotebookState = {
    ...emptyAgentState,
    sessionId: state.sessionId,
    sessionProvider: state.sessionProvider,
    turns,
  };
  await mkdir(stateDir, { recursive: true });
  await writeFileAtomically(filePath, `${JSON.stringify(stored, null, 2)}\n`, 0o600);
}

/** Deletes the persisted agent chat state file for `notebook` (refusing to follow symlinks). */
export async function deletePersistedAgentState(
  workspaceRoot: string,
  notebook: string,
): Promise<void> {
  const filePath = agentStateFile(workspaceRoot, notebook);
  if (await isSymlink(filePath)) return;
  await rm(filePath, { force: true }).catch(() => undefined);
}
