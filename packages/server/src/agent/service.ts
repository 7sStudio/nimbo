// Per-notebook live agent orchestrator: manages runs, provider/model discovery, provider-aware sessions,
// turn-level cell checkpoints (revert/accept), `@` mention hydration, and `agent.state` broadcasts.
import { randomBytes } from "node:crypto";

import type {
  AgentMention,
  AgentModelInfo,
  AgentNotebookState,
  AgentProviderId,
  AgentProviderInfo,
  AgentScope,
  AgentStep,
  AgentTurn,
  Cell,
  CellId,
  CellMeta,
  CellType,
} from "@jsnb/core";
import { JsnbError, emptyAgentState } from "@jsnb/core";

import type { Dispatch } from "../commands/dispatch.js";
import type { EventBus } from "../events/bus.js";
import type { Log } from "../events/log.js";
import type { Workspace } from "../notebook/workspace/workspace.js";
import { resolveNimboCliCommand, runCliAgent } from "./cliDriver.js";
import { detectProviders, resetProviderCache } from "./detect.js";
import type { HttpConversation } from "./httpDriver.js";
import { runHttpAgent } from "./httpDriver.js";
import { installProviderMcp } from "./mcpConfig.js";
import { hydrateMentions } from "./mentions.js";
import { listProviderModels, resolveModelAndEffort } from "./models.js";
import {
  deletePersistedAgentState,
  loadPersistedAgentStateSync,
  savePersistedAgentState,
} from "./persist.js";
import { buildSystemPrompt, buildTurnPrompt, extractMissingSecrets } from "./prompt.js";

type PromptRequest = {
  readonly notebook: string;
  readonly prompt: string;
  readonly cell?: CellId;
  readonly provider?: AgentProviderId;
  readonly model?: string;
  readonly effort?: string;
  readonly mentions?: readonly AgentMention[];
  readonly scope?: AgentScope;
};

export type AgentService = {
  readonly providers: () => Promise<{
    readonly providers: readonly AgentProviderInfo[];
    readonly defaultProvider: AgentProviderId | null;
    readonly defaultScope: AgentScope;
  }>;
  readonly models: (provider: AgentProviderId) => Promise<{
    readonly models: readonly AgentModelInfo[];
  }>;
  readonly state: (notebook: string) => AgentNotebookState;
  readonly prompt: (request: PromptRequest) => Promise<{
    readonly runId: string;
    readonly provider: AgentProviderId;
    readonly scope: AgentScope;
  }>;
  readonly cancel: (notebook: string) => { readonly cancelled: boolean };
  readonly reset: (notebook: string) => Promise<{ readonly ok: true }>;
  readonly revertTurn: (notebook: string, runId: string) => Promise<{ readonly reverted: number }>;
  readonly acceptTurn: (notebook: string, runId: string) => Promise<{ readonly accepted: number }>;
  readonly installMcp: (
    provider: AgentProviderId,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly close: () => void;
};

type CellSnapshotEntry = {
  readonly id: CellId;
  readonly type: CellType;
  readonly source: string;
  readonly meta: CellMeta;
};

type TurnCheckpoint = {
  readonly beforeCells: readonly CellSnapshotEntry[];
  readonly addedIds: readonly CellId[];
  readonly editedIds: readonly CellId[];
  readonly deletedIds: readonly CellId[];
};

type NotebookSlot = {
  state: AgentNotebookState;
  abort: AbortController | null;
  httpConversation: HttpConversation;
  checkpoints: Map<string, TurnCheckpoint>;
  saveGen: number;
  saveQueue: Promise<void>;
};

const maxTurnsPerNotebook = 30;
const resumableCliProviders: ReadonlySet<AgentProviderId> = new Set(["claude", "antigravity"]);

const staleSessionPattern =
  /conversation\s+["']?[^"'\s]+["']?\s+not\s+found|session\s+["']?[^"'\s]+["']?\s+not\s+found|no\s+conversation\s+found/iu;

function isStaleSessionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return staleSessionPattern.test(msg);
}

function snapshotCells(cells: readonly Cell[]): readonly CellSnapshotEntry[] {
  return cells.map((cell) => ({
    id: cell.id,
    type: cell.type,
    source: cell.source,
    meta: cell.meta,
  }));
}

function diffTurnCells(
  beforeCells: readonly CellSnapshotEntry[],
  afterCells: readonly Cell[],
): {
  readonly changedCells: readonly CellId[];
  readonly checkpoint: TurnCheckpoint;
} {
  const beforeById = new Map(beforeCells.map((c) => [c.id, c]));
  const afterById = new Map(afterCells.map((c) => [c.id, c]));
  const addedIds: CellId[] = [];
  const editedIds: CellId[] = [];
  const deletedIds: CellId[] = [];

  for (const cell of afterCells) {
    const prev = beforeById.get(cell.id);
    if (prev === undefined) {
      addedIds.push(cell.id);
    } else if (prev.source !== cell.source || prev.type !== cell.type) {
      editedIds.push(cell.id);
    }
  }
  for (const prev of beforeCells) {
    if (!afterById.has(prev.id)) {
      deletedIds.push(prev.id);
    }
  }

  return {
    changedCells: [...addedIds, ...editedIds, ...deletedIds],
    checkpoint: { beforeCells, addedIds, editedIds, deletedIds },
  };
}

/** Resolves whether a provider run resumes an existing session or starts fresh (optionally carrying prior turns). */
export function resolveSessionAction(options: {
  readonly nextProvider: AgentProviderId;
  readonly sessionId: string | null;
  readonly sessionProvider: AgentProviderId | null;
  readonly turns: readonly AgentTurn[];
  readonly onProviderSwitch: "carryContext" | "new";
}): {
  readonly resumeSessionId: string | null;
  readonly carryTurns: readonly AgentTurn[];
  readonly resetHttpHistory: boolean;
} {
  const lastProvider = options.sessionProvider ?? options.turns.at(-1)?.provider ?? null;
  const switched = lastProvider !== null && lastProvider !== options.nextProvider;

  if (!switched) {
    if (resumableCliProviders.has(options.nextProvider)) {
      const canResume =
        options.sessionId !== null && options.sessionProvider === options.nextProvider;
      return {
        resumeSessionId: canResume ? options.sessionId : null,
        carryTurns: [],
        resetHttpHistory: false,
      };
    }
    if (options.nextProvider === "http") {
      return {
        resumeSessionId: null,
        carryTurns: [],
        resetHttpHistory: false,
      };
    }
    return {
      resumeSessionId: null,
      carryTurns: options.turns,
      resetHttpHistory: false,
    };
  }

  return {
    resumeSessionId: null,
    carryTurns: options.onProviderSwitch === "carryContext" ? options.turns : [],
    resetHttpHistory: true,
  };
}

export function createAgentService(options: {
  readonly workspace: Workspace;
  readonly bus: EventBus;
  readonly log: Log;
  readonly now: () => Date;
  readonly dispatch: () => Dispatch;
}): AgentService {
  const slots = new Map<string, NotebookSlot>();

  const slotOf = (notebook: string): NotebookSlot => {
    const existing = slots.get(notebook);
    if (existing !== undefined) return existing;
    const restored = loadPersistedAgentStateSync(options.workspace.facts.root, notebook);
    const created: NotebookSlot = {
      state: restored ?? emptyAgentState,
      abort: null,
      httpConversation: { messages: [] },
      checkpoints: new Map(),
      saveGen: 0,
      saveQueue: Promise.resolve(),
    };
    slots.set(notebook, created);
    return created;
  };

  const persistState = (
    notebook: string,
    slot: NotebookSlot,
    snapshot: AgentNotebookState,
  ): Promise<void> => {
    const gen = ++slot.saveGen;
    const redact = options.workspace.redactor.view("file");
    slot.saveQueue = slot.saveQueue
      .then(async () => {
        if (slot.saveGen !== gen) return;
        await savePersistedAgentState(options.workspace.facts.root, notebook, snapshot, redact);
      })
      .catch((error: unknown) => {
        options.log.warn({ err: error, notebook }, "could not persist agent state");
      });
    return slot.saveQueue;
  };

  const publish = (notebook: string, slot: NotebookSlot): void => {
    options.bus.emit(notebook, "agent.state", slot.state);
  };

  const pruneCheckpoints = (slot: NotebookSlot): void => {
    const liveIds = new Set(slot.state.turns.map((t) => t.id));
    for (const id of slot.checkpoints.keys()) {
      if (!liveIds.has(id)) slot.checkpoints.delete(id);
    }
  };

  const updateTurn = (
    notebook: string,
    slot: NotebookSlot,
    runId: string,
    patch: (turn: AgentTurn) => AgentTurn,
  ): void => {
    const turns = slot.state.turns.map((t) => (t.id === runId ? patch(t) : t));
    slot.state = { ...slot.state, turns };
    publish(notebook, slot);
  };

  return {
    providers: async () => {
      const settings = options.workspace.settings.current();
      const detected = await detectProviders(settings, options.now);
      return {
        providers: [...detected.providers],
        defaultProvider: detected.defaultProvider,
        defaultScope: settings["agent.scope"],
      };
    },

    models: async (provider) => {
      const settings = options.workspace.settings.current();
      const detected = await detectProviders(settings, options.now);
      const models = await listProviderModels({
        provider,
        settings,
        binaries: detected.binaries,
        now: options.now,
      });
      return { models };
    },

    state: (notebook) => {
      const existing = slots.get(notebook);
      if (existing !== undefined) return existing.state;
      const restored = loadPersistedAgentStateSync(options.workspace.facts.root, notebook);
      if (restored === null) return emptyAgentState;
      const created: NotebookSlot = {
        state: restored,
        abort: null,
        httpConversation: { messages: [] },
        checkpoints: new Map(),
        saveGen: 0,
        saveQueue: Promise.resolve(),
      };
      slots.set(notebook, created);
      return restored;
    },

    prompt: async (request) => {
      const session = await options.workspace.notebooks.require(request.notebook);
      const nbRef = session.ref;
      const slot = slotOf(nbRef);
      if (slot.state.running) {
        throw new JsnbError({
          name: "AgentBusy",
          message: "An agent run is already in progress for this notebook. Stop it first.",
          data: { notebook: nbRef },
        });
      }

      const settings = options.workspace.settings.current();
      const detected = await detectProviders(settings, options.now);
      const provider = request.provider ?? detected.defaultProvider;
      if (provider === null) {
        throw new JsnbError({
          name: "AgentUnavailable",
          message:
            "No agent provider is available. Install Claude Code (`claude`), Antigravity CLI (`agy`), Cursor CLI (`cursor-agent`), Codex (`codex`), Gemini CLI (`gemini`), Grok Build (`grok`), or OpenCode, or configure `agent.http.baseUrl` in User Settings.",
          data: {},
        });
      }
      const providerInfo = detected.providers.find((p) => p.id === provider);
      if (providerInfo?.available !== true) {
        throw new JsnbError({
          name: "AgentUnavailable",
          message: `Agent provider "${provider}" is not available: ${providerInfo?.detail ?? "not found"}.`,
          data: { provider },
        });
      }

      const scope = request.scope ?? settings["agent.scope"];
      const requestedModel = request.model?.trim();
      const configuredModel = settings["agent.model"]?.trim();
      const overrideModel =
        (requestedModel !== undefined && requestedModel !== "" ? requestedModel : undefined) ??
        (configuredModel !== undefined && configuredModel !== "" ? configuredModel : undefined);
      const resolved = await resolveModelAndEffort({
        provider,
        model: overrideModel ?? null,
        effort: request.effort ?? null,
        settings,
        binaries: detected.binaries,
        now: options.now,
      });

      const sessionPlan = resolveSessionAction({
        nextProvider: provider,
        sessionId: slot.state.sessionId,
        sessionProvider: slot.state.sessionProvider,
        turns: slot.state.turns,
        onProviderSwitch: settings["agent.onProviderSwitch"],
      });

      const priorTurnsSnapshot = slot.state.turns;
      const runId = `ag_${randomBytes(4).toString("hex")}`;
      const notebookState = session.state();
      const preTurnCells = snapshotCells(notebookState.cells);
      const diagnostics = await options.workspace.language.diagnostics(nbRef).catch(() => []);
      const { errors } = session.errors();
      const hydratedMentions =
        request.mentions !== undefined && request.mentions.length > 0
          ? await hydrateMentions({
              mentions: request.mentions,
              session,
              notebook: notebookState,
              diagnostics,
              errors: errors.map((e) => ({ cell: e.cell, error: e.error })),
              workspaceRoot: options.workspace.facts.root,
              redact: options.workspace.redactor.view("agent"),
            })
          : [];
      const cliCommand = provider === "http" ? undefined : resolveNimboCliCommand();

      const buildPrompts = (priorTurns: readonly AgentTurn[]) => {
        const promptCtx = {
          notebook: notebookState,
          workspaceRoot: options.workspace.facts.root,
          userPrompt: request.prompt,
          ...(request.cell === undefined ? {} : { targetCell: request.cell }),
          diagnostics,
          errors: errors.map((e) => ({ cell: e.cell, error: e.error })),
          scope,
          provider,
          ...(cliCommand === undefined ? {} : { cliCommand }),
          ...(priorTurns.length === 0 ? {} : { priorTurns }),
          ...(hydratedMentions.length === 0 ? {} : { mentions: hydratedMentions }),
        };
        return {
          systemPrompt: buildSystemPrompt(promptCtx),
          turnPrompt: buildTurnPrompt(promptCtx),
        };
      };

      const { systemPrompt, turnPrompt } = buildPrompts(sessionPlan.carryTurns);

      const newTurn: AgentTurn = {
        id: runId,
        prompt: request.prompt,
        ...(request.cell === undefined ? {} : { cell: request.cell }),
        provider,
        ...(resolved.turnModel === undefined ? {} : { model: resolved.turnModel }),
        ...(resolved.turnEffort === undefined ? {} : { effort: resolved.turnEffort }),
        scope,
        status: "running",
        startedAt: options.now().toISOString(),
        steps: [],
        text: "",
      };
      const abort = new AbortController();
      slot.abort = abort;
      // Preserve existing sessionId/sessionProvider until the turn succeeds so a failed switch does not clobber a live session.
      slot.state = {
        ...slot.state,
        running: true,
        activeRunId: runId,
        activeCell: request.cell ?? null,
        turns: [...slot.state.turns.slice(-(maxTurnsPerNotebook - 1)), newTurn],
      };
      pruneCheckpoints(slot);
      publish(nbRef, slot);

      let capturedSessionId: string | null = sessionPlan.resumeSessionId;
      const isActiveRun = (): boolean => slot.state.activeRunId === runId && slot.abort === abort;
      const callbacks = {
        onSessionId: (id: string): void => {
          if (!isActiveRun()) return;
          capturedSessionId = id;
        },
        onStepStart: (step: AgentStep): void => {
          if (!isActiveRun()) return;
          updateTurn(nbRef, slot, runId, (turn) => {
            const exists = turn.steps.some((s) => s.id === step.id);
            const steps = exists
              ? turn.steps.map((s) => (s.id === step.id ? step : s))
              : [...turn.steps, step];
            return { ...turn, steps };
          });
        },
        onStepDone: (id: string, status: "ok" | "error", detail?: string): void => {
          if (!isActiveRun()) return;
          updateTurn(nbRef, slot, runId, (turn) => ({
            ...turn,
            steps: turn.steps.map((s) =>
              s.id === id ? { ...s, status, ...(detail === undefined ? {} : { detail }) } : s,
            ),
          }));
        },
        onText: (text: string, append: boolean): void => {
          if (!isActiveRun()) return;
          updateTurn(nbRef, slot, runId, (turn) => ({
            ...turn,
            text: append ? `${turn.text}${text}` : text,
          }));
        },
        onActiveCell: (cell: CellId | null): void => {
          if (!isActiveRun()) return;
          if (slot.state.activeCell !== cell) {
            slot.state = { ...slot.state, activeCell: cell };
            publish(nbRef, slot);
          }
        },
      };

      const recordCheckpoint = (): readonly CellId[] => {
        try {
          const afterCells = session.state().cells;
          const { changedCells, checkpoint } = diffTurnCells(preTurnCells, afterCells);
          if (changedCells.length > 0) {
            slot.checkpoints.set(runId, checkpoint);
          }
          return changedCells;
        } catch {
          return [];
        }
      };

      const execute = async (): Promise<void> => {
        if (provider === "http") {
          if (sessionPlan.resetHttpHistory) {
            slot.httpConversation = { messages: [] };
          }
          await runHttpAgent({
            settings,
            model: resolved.cliModel ?? null,
            systemPrompt,
            turnPrompt,
            dispatch: options.dispatch(),
            conversation: slot.httpConversation,
            signal: abort.signal,
            callbacks,
          });
          return;
        }
        const binary = detected.binaries.get(provider) ?? provider;
        const mcpConfigured = providerInfo.mcpConfigured === true;
        try {
          await runCliAgent({
            provider,
            binary,
            workspaceRoot: options.workspace.facts.root,
            notebookPath: nbRef,
            systemPrompt,
            turnPrompt,
            scope,
            mcpConfigured,
            model: resolved.cliModel ?? null,
            effort: resolved.cliEffort ?? null,
            sessionId: sessionPlan.resumeSessionId,
            signal: abort.signal,
            callbacks,
          });
        } catch (error: unknown) {
          // If an existing session expired or vanished on disk, retry once with a fresh session carrying prior turns.
          if (
            !abort.signal.aborted &&
            sessionPlan.resumeSessionId !== null &&
            isStaleSessionError(error)
          ) {
            capturedSessionId = null;
            const retryPrompts = buildPrompts(priorTurnsSnapshot);
            await runCliAgent({
              provider,
              binary,
              workspaceRoot: options.workspace.facts.root,
              notebookPath: nbRef,
              systemPrompt: retryPrompts.systemPrompt,
              turnPrompt: retryPrompts.turnPrompt,
              scope,
              mcpConfigured,
              model: resolved.cliModel ?? null,
              effort: resolved.cliEffort ?? null,
              sessionId: null,
              signal: abort.signal,
              callbacks,
            });
            return;
          }
          throw error;
        }
      };

      void execute().then(
        async () => {
          if (!isActiveRun()) return;
          const finishedAt = options.now().toISOString();
          const changedCells = recordCheckpoint();
          const turns = slot.state.turns.map((t) => {
            if (t.id !== runId) return t;
            const missing = extractMissingSecrets(t.text);
            const steps = t.steps.map((s) =>
              s.status === "running" ? { ...s, status: "ok" as const } : s,
            );
            return {
              ...t,
              status: "ok" as const,
              endedAt: finishedAt,
              steps,
              ...(missing.length > 0 ? { missingSecrets: missing } : {}),
              ...(changedCells.length > 0 ? { changedCells } : {}),
            };
          });
          const nextState: AgentNotebookState = {
            ...slot.state,
            running: false,
            activeRunId: null,
            activeCell: null,
            sessionId: capturedSessionId,
            sessionProvider: capturedSessionId !== null || provider === "http" ? provider : null,
            turns,
          };
          await persistState(nbRef, slot, nextState);
          if (!isActiveRun()) return;
          slot.abort = null;
          slot.state = nextState;
          publish(nbRef, slot);
        },
        async (error: unknown) => {
          if (!isActiveRun()) return;
          const cancelled = abort.signal.aborted;
          const message = error instanceof Error ? error.message : String(error);
          if (!cancelled)
            options.log.warn({ err: error, notebook: nbRef, provider }, "agent run failed");
          const finishedAt = options.now().toISOString();
          const changedCells = recordCheckpoint();
          const finalStepStatus: "ok" | "error" = cancelled ? "ok" : "error";
          const finalTurnStatus: "cancelled" | "error" = cancelled ? "cancelled" : "error";
          const clearStaleSession =
            !cancelled && sessionPlan.resumeSessionId !== null && isStaleSessionError(error);
          const turns = slot.state.turns.map((t) => {
            if (t.id !== runId) return t;
            const steps = t.steps.map((s) =>
              s.status === "running" ? { ...s, status: finalStepStatus } : s,
            );
            return {
              ...t,
              status: finalTurnStatus,
              endedAt: finishedAt,
              steps,
              ...(cancelled ? {} : { error: message }),
              ...(changedCells.length > 0 ? { changedCells } : {}),
            };
          });
          const nextState: AgentNotebookState = {
            ...slot.state,
            running: false,
            activeRunId: null,
            activeCell: null,
            ...(clearStaleSession ? { sessionId: null, sessionProvider: null } : {}),
            turns,
          };
          await persistState(nbRef, slot, nextState);
          if (!isActiveRun()) return;
          slot.abort = null;
          slot.state = nextState;
          publish(nbRef, slot);
        },
      );

      return { runId, provider, scope };
    },

    cancel: (notebook) => {
      const slot = slots.get(notebook);
      if (slot?.abort === null || slot === undefined) return { cancelled: false };
      slot.abort.abort();
      return { cancelled: true };
    },

    reset: async (notebook) => {
      const slot = slots.get(notebook);
      if (slot !== undefined) {
        slot.abort?.abort();
        slot.abort = null;
        slot.httpConversation = { messages: [] };
        slot.checkpoints.clear();
        slot.saveGen += 1;
        slot.state = emptyAgentState;
        publish(notebook, slot);
        slot.saveQueue = slot.saveQueue
          .then(() => deletePersistedAgentState(options.workspace.facts.root, notebook))
          .catch(() => undefined);
        await slot.saveQueue;
      } else {
        await deletePersistedAgentState(options.workspace.facts.root, notebook);
      }
      return { ok: true };
    },

    revertTurn: async (notebook, runId) => {
      const session = await options.workspace.notebooks.require(notebook);
      const nbRef = session.ref;
      const slot = slots.get(nbRef);
      const turn = slot?.state.turns.find((t) => t.id === runId);
      if (slot === undefined || turn === undefined) {
        throw new JsnbError({
          name: "NotFound",
          message: `Agent turn "${runId}" was not found for this notebook.`,
          data: { notebook: nbRef, runId },
        });
      }
      if (slot.state.running && slot.state.activeRunId === runId) {
        throw new JsnbError({
          name: "AgentBusy",
          message: "Cannot revert an agent turn that is still running. Stop it first.",
          data: { notebook: nbRef, runId },
        });
      }
      if (turn.reverted === true) return { reverted: 0 };

      const checkpoint = slot.checkpoints.get(runId);
      if (checkpoint === undefined) return { reverted: 0 };

      const editor = { client: "ui" as const };
      const currentIds = new Set(session.state().cells.map((c) => c.id));
      const beforeById = new Map(checkpoint.beforeCells.map((c) => [c.id, c]));
      const deletedSet = new Set(checkpoint.deletedIds);
      let reverted = 0;

      // 1. Re-add cells deleted during this turn in their original order.
      for (let i = 0; i < checkpoint.beforeCells.length; i++) {
        const entry = checkpoint.beforeCells[i];
        if (entry === undefined || !deletedSet.has(entry.id) || currentIds.has(entry.id)) continue;
        let after: CellId | null = null;
        for (let j = i - 1; j >= 0; j--) {
          const prev = checkpoint.beforeCells[j];
          if (prev !== undefined && currentIds.has(prev.id)) {
            after = prev.id;
            break;
          }
        }
        session.add({ id: entry.id, type: entry.type, source: entry.source, after }, editor);
        const metaRestore: Record<string, unknown> = {};
        if (entry.meta.title !== undefined) metaRestore.title = entry.meta.title;
        if (entry.meta.manual !== undefined) metaRestore.manual = entry.meta.manual;
        if (Object.keys(metaRestore).length > 0) {
          session.update({ cell: entry.id, meta: metaRestore }, editor);
        }
        currentIds.add(entry.id);
        reverted += 1;
      }

      // 2. Restore cells edited during this turn to their pre-turn source and type.
      const currentById = new Map(session.state().cells.map((c) => [c.id, c]));
      for (const id of checkpoint.editedIds) {
        const before = beforeById.get(id);
        const current = currentById.get(id);
        if (before === undefined || current === undefined) continue;
        if (current.source !== before.source || current.type !== before.type) {
          session.update({ cell: id, source: before.source, type: before.type }, editor);
          reverted += 1;
        }
      }

      // 3. Delete cells added during this turn.
      for (const id of checkpoint.addedIds) {
        if (!currentIds.has(id)) continue;
        session.remove(id);
        currentIds.delete(id);
        reverted += 1;
      }

      updateTurn(nbRef, slot, runId, (t) => ({ ...t, reverted: true }));
      await persistState(nbRef, slot, slot.state);
      return { reverted };
    },

    acceptTurn: async (notebook, runId) => {
      const session = await options.workspace.notebooks.require(notebook);
      const nbRef = session.ref;
      const slot = slots.get(nbRef);
      const turn = slot?.state.turns.find((t) => t.id === runId);
      if (slot === undefined || turn === undefined) {
        throw new JsnbError({
          name: "NotFound",
          message: `Agent turn "${runId}" was not found for this notebook.`,
          data: { notebook: nbRef, runId },
        });
      }
      const currentById = new Map(session.state().cells.map((c) => [c.id, c]));
      let accepted = 0;
      for (const id of turn.changedCells ?? []) {
        const current = currentById.get(id);
        if (current?.meta.lastEdit?.review !== undefined) {
          session.markReviewed(id);
          accepted += 1;
        }
      }
      if (accepted > 0) {
        await persistState(nbRef, slot, slot.state);
      }
      return { accepted };
    },

    installMcp: async (provider) => {
      const result = await installProviderMcp(provider);
      if (result.ok) resetProviderCache();
      return result;
    },

    close: () => {
      for (const slot of slots.values()) {
        slot.abort?.abort();
        slot.abort = null;
        slot.checkpoints.clear();
      }
      slots.clear();
    },
  };
}
