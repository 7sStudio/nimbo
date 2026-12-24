// Atomic, symlink-safe, secret-redacted persistence of per-notebook agent chat state & checkpoints under `.nimbo/state/`.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import type {
  AgentNotebookState,
  AgentStep,
  AgentTurn,
  CellId,
  CellMeta,
  CellType,
} from "@jsnb/core";
import {
  AgentNotebookState as AgentNotebookStateSchema,
  CellId as CellIdSchema,
  CellMeta as CellMetaSchema,
  CellType as CellTypeSchema,
  emptyAgentState,
} from "@jsnb/core";
import { z } from "zod";

import { isSymlink, writeFileAtomically } from "./atomicFile.js";

function redactJsonValue(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, redact));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactJsonValue(v, redact);
    return out;
  }
  return value;
}

const maxPersistedTurns = 30;
const maxPersistedCheckpoints = 12;
const maxCheckpointBytes = 512 * 1024;

const CellSnapshotEntrySchema = z.object({
  id: CellIdSchema,
  type: CellTypeSchema,
  source: z.string(),
  meta: CellMetaSchema,
  redacted: z.boolean().optional(),
});

const AfterCellStampSchema = z.object({
  hash: z.string(),
  type: CellTypeSchema,
});

const TurnCheckpointSchema = z.object({
  beforeCells: z.array(CellSnapshotEntrySchema),
  addedIds: z.array(CellIdSchema),
  editedIds: z.array(CellIdSchema),
  deletedIds: z.array(CellIdSchema),
  afterStamps: z.record(CellIdSchema, AfterCellStampSchema).optional(),
});

export type CellSnapshotEntry = {
  readonly id: CellId;
  readonly type: CellType;
  readonly source: string;
  readonly meta: CellMeta;
  /** The stored source is not the cell's own: a secret in it was masked. */
  readonly redacted?: boolean | undefined;
};

export type AfterCellStamp = {
  readonly hash: string;
  readonly type: CellType;
};

export type TurnCheckpoint = {
  readonly beforeCells: readonly CellSnapshotEntry[];
  readonly addedIds: readonly CellId[];
  readonly editedIds: readonly CellId[];
  readonly deletedIds: readonly CellId[];
  readonly afterStamps?: Readonly<Record<CellId, AfterCellStamp>> | undefined;
};

export type PersistedAgentBundle = {
  readonly state: AgentNotebookState;
  readonly checkpoints: ReadonlyMap<string, TurnCheckpoint>;
};

const StoredCheckpointsSchema = z.record(z.string(), TurnCheckpointSchema);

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
    ...(turn.selection === undefined
      ? {}
      : { selection: { ...turn.selection, text: redact(turn.selection.text) } }),
  };
}

function redactCheckpoint(
  checkpoint: TurnCheckpoint,
  redact: (text: string) => string,
): TurnCheckpoint {
  return {
    beforeCells: checkpoint.beforeCells.map((entry) => {
      const metaParsed = CellMetaSchema.safeParse(redactJsonValue(entry.meta, redact));
      const source = redact(entry.source);
      const meta = metaParsed.success ? metaParsed.data : {};
      // a review whose earlier code held a secret cannot be offered again: undoing it would write the mask
      const whole = JSON.stringify(meta.lastEdit) === JSON.stringify(entry.meta.lastEdit);
      return {
        id: entry.id,
        type: entry.type,
        source,
        meta: whole ? meta : { ...meta, lastEdit: undefined },
        ...(source === entry.source && entry.redacted !== true ? {} : { redacted: true }),
      };
    }),
    addedIds: [...checkpoint.addedIds],
    editedIds: [...checkpoint.editedIds],
    deletedIds: [...checkpoint.deletedIds],
    ...(checkpoint.afterStamps === undefined ? {} : { afterStamps: { ...checkpoint.afterStamps } }),
  };
}

function capCheckpoints(
  turns: readonly AgentTurn[],
  checkpoints: ReadonlyMap<string, TurnCheckpoint> | undefined,
  redact: (text: string) => string,
): Record<string, TurnCheckpoint> {
  if (checkpoints === undefined || checkpoints.size === 0) return {};
  const kept: Record<string, TurnCheckpoint> = {};
  let count = 0;
  let totalBytes = 0;
  for (let i = turns.length - 1; i >= 0 && count < maxPersistedCheckpoints; i -= 1) {
    const turn = turns[i];
    if (turn === undefined || turn.reverted === true) continue;
    const raw = checkpoints.get(turn.id);
    if (raw === undefined) continue;
    const clean = redactCheckpoint(raw, redact);
    const bytes = Buffer.byteLength(JSON.stringify(clean), "utf8");
    if (totalBytes + bytes > maxCheckpointBytes && count > 0) break;
    kept[turn.id] = clean;
    totalBytes += bytes;
    count += 1;
  }
  return kept;
}

function isSymlinkSync(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Loads persisted agent chat state and turn checkpoints synchronously (null if absent, symlink, or invalid). */
export function loadPersistedAgentBundleSync(
  workspaceRoot: string,
  notebook: string,
): PersistedAgentBundle | null {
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
    const raw: unknown = JSON.parse(text);
    const parsed = AgentNotebookStateSchema.safeParse(raw);
    if (!parsed.success) return null;
    const turns = parsed.data.turns
      .slice(-maxPersistedTurns)
      .map((turn) =>
        turn.status === "running" ? { ...turn, status: "cancelled" as const } : turn,
      );
    const state: AgentNotebookState = {
      running: false,
      activeRunId: null,
      activeCell: null,
      sessionId: parsed.data.sessionId,
      sessionProvider: parsed.data.sessionProvider,
      turns,
    };
    const checkpoints = new Map<string, TurnCheckpoint>();
    if (raw !== null && typeof raw === "object") {
      const rawCp: unknown = Reflect.get(raw, "checkpoints");
      const parsedCp = StoredCheckpointsSchema.safeParse(rawCp);
      if (parsedCp.success) {
        const liveIds = new Set(turns.map((t) => t.id));
        for (const [runId, cp] of Object.entries(parsedCp.data)) {
          if (liveIds.has(runId)) checkpoints.set(runId, cp);
        }
      }
    }
    return { state, checkpoints };
  } catch {
    return null;
  }
}

/** Loads persisted agent chat state for a notebook synchronously (returning null if absent, symlink, or invalid). */
export function loadPersistedAgentStateSync(
  workspaceRoot: string,
  notebook: string,
): AgentNotebookState | null {
  return loadPersistedAgentBundleSync(workspaceRoot, notebook)?.state ?? null;
}

/** Saves redacted, quiescent agent state (and capped checkpoints) atomically, refusing symlinks. */
export async function savePersistedAgentState(
  workspaceRoot: string,
  notebook: string,
  state: AgentNotebookState,
  redact: (text: string) => string,
  checkpoints?: ReadonlyMap<string, TurnCheckpoint>,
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

  const storedCheckpoints = capCheckpoints(turns, checkpoints, redact);
  const stored: AgentNotebookState & {
    readonly checkpoints?: Readonly<Record<string, TurnCheckpoint>>;
  } = {
    ...emptyAgentState,
    sessionId: state.sessionId,
    sessionProvider: state.sessionProvider,
    turns,
    ...(Object.keys(storedCheckpoints).length > 0 ? { checkpoints: storedCheckpoints } : {}),
  };
  await mkdir(stateDir, { recursive: true });
  await writeFileAtomically(filePath, `${JSON.stringify(stored, null, 2)}\n`, 0o600);
}

/** Moves the persisted agent chat state file when a notebook is renamed (refusing symlinks). */
export async function movePersistedAgentState(
  workspaceRoot: string,
  from: string,
  to: string,
): Promise<void> {
  if (from === to) return;
  const nimboDir = join(workspaceRoot, ".nimbo");
  const stateDir = join(nimboDir, "state");
  const src = agentStateFile(workspaceRoot, from);
  const dst = agentStateFile(workspaceRoot, to);
  if (
    (await isSymlink(nimboDir)) ||
    (await isSymlink(stateDir)) ||
    (await isSymlink(src)) ||
    (await isSymlink(dst))
  ) {
    return;
  }
  await rename(src, dst).catch(() => undefined);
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
