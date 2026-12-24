// Per-notebook live agent orchestrator: manages runs, provider/model discovery, provider-aware sessions,
// turn-level cell checkpoints (revert/accept), `@` mention hydration, and `agent.state` broadcasts.
import { randomBytes } from "node:crypto";

import type {
  AgentAccess,
  AgentMention,
  AgentMode,
  AgentModelInfo,
  AgentNotebookState,
  AgentProviderId,
  AgentProviderInfo,
  AgentSelection,
  AgentStep,
  AgentTurn,
  Cell,
  CellId,
} from "@jsnb/core";
import { JsnbError, emptyAgentState, isEditOfTurn, textHash } from "@jsnb/core";

import type { Dispatch } from "../commands/dispatch.js";
import type { EventBus } from "../events/bus.js";
import type { Log } from "../events/log.js";
import type { Session } from "../notebook/session/session.js";
import type { Workspace } from "../notebook/workspace/workspace.js";
import { isReadOnly, resolveNimboCliCommand, runCliAgent } from "./cliDriver.js";
import { detectProviders, resetProviderCache } from "./detect.js";
import type { HttpConversation } from "./httpDriver.js";
import { runHttpAgent } from "./httpDriver.js";
import { turnCheckpoint } from "./historyTurn.js";
import type { TurnJournal } from "./journal.js";
import { createTurnJournal } from "./journal.js";
import { installProviderMcp } from "./mcpConfig.js";
import { hydrateMentions } from "./mentions.js";
import { listProviderModels, resolveModelAndEffort } from "./models.js";
import type { CellSnapshotEntry, TurnCheckpoint } from "./persist.js";
import {
  deletePersistedAgentState,
  loadPersistedAgentBundleSync,
  movePersistedAgentState,
  savePersistedAgentState,
} from "./persist.js";
import { buildSystemPrompt, buildTurnPrompt, extractMissingSecrets } from "./prompt.js";

type PromptRequest = {
  readonly notebook: string;
  readonly prompt: string;
  readonly cell?: CellId;
  readonly selection?: AgentSelection;
  readonly provider?: AgentProviderId;
  readonly model?: string;
  readonly effort?: string;
  readonly mentions?: readonly AgentMention[];
  readonly access?: AgentAccess;
  readonly mode?: AgentMode;
};

export type AgentService = {
  readonly providers: () => Promise<{
    readonly providers: readonly AgentProviderInfo[];
    readonly defaultProvider: AgentProviderId | null;
  }>;
  readonly models: (provider: AgentProviderId) => Promise<{
    readonly models: readonly AgentModelInfo[];
  }>;
  readonly state: (notebook: string) => AgentNotebookState;
  readonly prompt: (request: PromptRequest) => Promise<{
    readonly runId: string;
    readonly provider: AgentProviderId;
    readonly access: AgentAccess;
  }>;
  readonly cancel: (notebook: string) => { readonly cancelled: boolean };
  readonly reset: (notebook: string) => Promise<{ readonly ok: true }>;
  readonly revertTurn: (
    notebook: string,
    runId: string,
  ) => Promise<{ readonly reverted: number; readonly kept: readonly CellId[] }>;
  readonly acceptTurn: (notebook: string, runId: string) => Promise<{ readonly accepted: number }>;
  /** One change of an agent's edit was undone, or that taken back, `was` the cell's code until then: the turn can still
   * be undone whole. */
  readonly changeFollowed: (
    notebook: string,
    change: { readonly was: string; readonly cell: Cell },
  ) => Promise<void>;
  readonly installMcp: (
    provider: AgentProviderId,
  ) => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly moveNotebook: (from: string, to: string) => Promise<void>;
  readonly removeNotebook: (notebook: string) => Promise<void>;
  readonly close: () => Promise<void>;
};

type NotebookSlot = {
  notebook: string;
  state: AgentNotebookState;
  abort: AbortController | null;
  runningPromise: Promise<void> | null;
  httpConversation: HttpConversation;
  checkpoints: Map<string, TurnCheckpoint>;
  /** What the running turn has done so far. */
  journal: TurnJournal | null;
  saveGen: number;
  saveQueue: Promise<void>;
  /** A prompt is being prepared: it takes the notebook before its turn shows as running. */
  starting: boolean;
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

/** Resolves whether a provider run resumes an existing session or starts fresh (optionally carrying prior turns). */
export function resolveSessionAction(options: {
  readonly nextProvider: AgentProviderId;
  readonly sessionId: string | null;
  readonly sessionProvider: AgentProviderId | null;
  readonly turns: readonly AgentTurn[];
  readonly onProviderSwitch: "carryContext" | "new";
  /** The HTTP conversation is still in memory; after a restart only the turns are. */
  readonly httpHistory?: boolean;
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
        carryTurns: canResume ? [] : options.turns,
        resetHttpHistory: false,
      };
    }
    if (options.nextProvider === "http") {
      return {
        resumeSessionId: null,
        carryTurns: options.httpHistory === false ? options.turns : [],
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
    const restored = loadPersistedAgentBundleSync(options.workspace.facts.root, notebook);
    const created: NotebookSlot = {
      notebook,
      state: restored?.state ?? emptyAgentState,
      abort: null,
      runningPromise: null,
      httpConversation: { messages: [] },
      checkpoints: new Map(restored?.checkpoints ?? []),
      journal: null,
      saveGen: 0,
      saveQueue: Promise.resolve(),
      starting: false,
    };
    slots.set(notebook, created);
    return created;
  };

  const persistState = (slot: NotebookSlot, snapshot: AgentNotebookState): Promise<void> => {
    const gen = ++slot.saveGen;
    const redact = options.workspace.redactor.view("file");
    const targetRef = slot.notebook;
    const checkpointsSnapshot = new Map(slot.checkpoints);
    slot.saveQueue = slot.saveQueue
      .then(async () => {
        if (slot.saveGen !== gen) return;
        await savePersistedAgentState(
          options.workspace.facts.root,
          targetRef,
          snapshot,
          redact,
          checkpointsSnapshot,
        );
      })
      .catch((error: unknown) => {
        options.log.warn({ err: error, notebook: targetRef }, "could not persist agent state");
      });
    return slot.saveQueue;
  };

  const publish = (slot: NotebookSlot): void => {
    options.bus.emit(slot.notebook, "agent.state", slot.state);
  };

  const pruneCheckpoints = (slot: NotebookSlot): void => {
    const liveIds = new Set(slot.state.turns.map((t) => t.id));
    for (const id of slot.checkpoints.keys()) {
      if (!liveIds.has(id)) slot.checkpoints.delete(id);
    }
  };

  const updateTurn = (
    slot: NotebookSlot,
    runId: string,
    patch: (turn: AgentTurn) => AgentTurn,
  ): void => {
    const turns = slot.state.turns.map((t) => (t.id === runId ? patch(t) : t));
    slot.state = { ...slot.state, turns };
    publish(slot);
  };

  const migrateNotebook = async (from: string, to: string): Promise<void> => {
    if (from === to) return;
    const existing = slots.get(from);
    if (existing !== undefined) {
      slots.delete(from);
      existing.notebook = to;
      slots.set(to, existing);
      existing.saveQueue = existing.saveQueue
        .then(() => movePersistedAgentState(options.workspace.facts.root, from, to))
        .catch(() => undefined);
      await existing.saveQueue;
      publish(existing);
    } else {
      await movePersistedAgentState(options.workspace.facts.root, from, to);
    }
  };

  /** Prepares a turn and starts it; the caller holds the notebook meanwhile. */
  const startTurn = async (
    request: PromptRequest,
    session: Session,
    slot: NotebookSlot,
  ): Promise<{
    readonly runId: string;
    readonly provider: AgentProviderId;
    readonly access: AgentAccess;
  }> => {
    const nbRef = session.ref;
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

    const access = request.access ?? settings["agent.access"];
    const mode: AgentMode = request.mode ?? "agent";
    const effectiveCell = request.cell ?? request.selection?.cell;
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
      httpHistory: slot.httpConversation.messages.length > 0,
    });

    const priorTurnsSnapshot = slot.state.turns;
    const runId = `ag_${randomBytes(4).toString("hex")}`;
    const notebookState = session.state();
    const readOnly = isReadOnly(access, mode);
    const writesFiles =
      provider !== "http" && !readOnly && (access !== "notebook" || providerInfo.confined !== true);
    const journal = createTurnJournal(snapshotCells(notebookState.cells), writesFiles);
    const diagnostics = await options.workspace.language.diagnostics(nbRef).catch(() => []);
    const { errors } = session.errors();
    const redactor = options.workspace.redactor;
    const agentRedact = (text: string): string =>
      !redactor.policy().reveals("agent") ? redactor.redact(text) : redactor.view("agent")(text);
    const hydratedMentions =
      request.mentions !== undefined && request.mentions.length > 0
        ? await hydrateMentions({
            mentions: request.mentions,
            session,
            notebook: notebookState,
            diagnostics,
            errors: errors.map((e) => ({ cell: e.cell, error: e.error })),
            workspaceRoot: options.workspace.facts.root,
            redact: agentRedact,
          })
        : [];
    const cliCommand = provider === "http" ? undefined : resolveNimboCliCommand();

    const buildPrompts = (priorTurns: readonly AgentTurn[]) => {
      const promptCtx = {
        notebook: notebookState,
        workspaceRoot: options.workspace.facts.root,
        userPrompt: request.prompt,
        ...(effectiveCell === undefined ? {} : { targetCell: effectiveCell }),
        ...(request.selection === undefined ? {} : { selection: request.selection }),
        mode,
        diagnostics,
        errors: errors.map((e) => ({ cell: e.cell, error: e.error })),
        access,
        provider,
        redact: agentRedact,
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

    const recorded = options.workspace.history.beginTurn(session, {
      run: runId,
      prompt: request.prompt,
      agent: provider,
      writesFiles,
    });

    const newTurn: AgentTurn = {
      id: runId,
      prompt: request.prompt,
      ...(effectiveCell === undefined ? {} : { cell: effectiveCell }),
      ...(request.selection === undefined ? {} : { selection: request.selection }),
      ...(request.mentions !== undefined && request.mentions.length > 0
        ? { mentions: [...request.mentions] }
        : {}),
      mode,
      provider,
      ...(resolved.turnModel === undefined ? {} : { model: resolved.turnModel }),
      ...(resolved.turnEffort === undefined ? {} : { effort: resolved.turnEffort }),
      access,
      status: "running",
      startedAt: options.now().toISOString(),
      steps: [],
      text: "",
      ...(recorded.before === null ? {} : { before: recorded.before }),
    };
    const abort = new AbortController();
    slot.abort = abort;
    // Preserve existing sessionId/sessionProvider until the turn succeeds so a failed switch does not clobber a live session.
    slot.state = {
      ...slot.state,
      running: true,
      activeRunId: runId,
      activeCell: effectiveCell ?? null,
      turns: [...slot.state.turns.slice(-(maxTurnsPerNotebook - 1)), newTurn],
    };
    pruneCheckpoints(slot);
    publish(slot);

    let capturedSessionId: string | null = sessionPlan.resumeSessionId;
    const isActiveRun = (): boolean => slot.state.activeRunId === runId && slot.abort === abort;
    const callbacks = {
      onSessionId: (id: string): void => {
        if (!isActiveRun()) return;
        capturedSessionId = id;
      },
      onStepStart: (step: AgentStep): void => {
        if (!isActiveRun()) return;
        updateTurn(slot, runId, (turn) => {
          const exists = turn.steps.some((s) => s.id === step.id);
          const steps = exists
            ? turn.steps.map((s) => (s.id === step.id ? step : s))
            : [...turn.steps, step];
          return { ...turn, steps };
        });
      },
      onStepDone: (id: string, status: "ok" | "error", detail?: string): void => {
        if (!isActiveRun()) return;
        updateTurn(slot, runId, (turn) => ({
          ...turn,
          steps: turn.steps.map((s) =>
            s.id === id ? { ...s, status, ...(detail === undefined ? {} : { detail }) } : s,
          ),
        }));
      },
      onText: (text: string, append: boolean): void => {
        if (!isActiveRun()) return;
        updateTurn(slot, runId, (turn) => ({
          ...turn,
          text: append ? `${turn.text}${text}` : text,
        }));
      },
      onActiveCell: (cell: CellId | null): void => {
        if (!isActiveRun()) return;
        if (slot.state.activeCell !== cell) {
          slot.state = { ...slot.state, activeCell: cell };
          publish(slot);
        }
      },
    };

    const stopListening = session.onChange(journal.record);
    slot.journal = journal;
    const stopJournal = (): void => {
      stopListening();
      if (slot.journal === journal) slot.journal = null;
    };
    /** The cells the turn changed, what undoing them needs kept; an edit of the notebook's file is taken in first. */
    const recordCheckpoint = async (): Promise<readonly CellId[]> => {
      if (writesFiles && settings["files.mergeExternalChanges"])
        await session.mergeDisk().catch((error: unknown) => {
          options.log.warn({ err: error, notebook: slot.notebook }, "the agent's file edits wait");
        });
      stopJournal();
      recorded.end();
      const made = journal.checkpoint();
      if (made === undefined) return [];
      slot.checkpoints.set(runId, made.checkpoint);
      return made.changedCells;
    };

    const execute = async (): Promise<void> => {
      if (provider === "http") {
        if (sessionPlan.resetHttpHistory) {
          slot.httpConversation = { messages: [] };
        }
        await runHttpAgent({
          settings,
          model: resolved.cliModel ?? null,
          mode,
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
          notebookPath: slot.notebook,
          systemPrompt,
          turnPrompt,
          access,
          mode,
          mcpConfigured,
          confined: providerInfo.confined === true,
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
            notebookPath: slot.notebook,
            systemPrompt: retryPrompts.systemPrompt,
            turnPrompt: retryPrompts.turnPrompt,
            access,
            mode,
            mcpConfigured,
            confined: providerInfo.confined === true,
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

    const runPromise = execute()
      .then(
        async () => {
          if (!isActiveRun()) return;
          const changedCells = await recordCheckpoint();
          const finishedAt = options.now().toISOString(); // the edits taken in from the file are the turn's too
          if (!isActiveRun()) return;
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
          await persistState(slot, nextState);
          if (!isActiveRun()) return;
          slot.abort = null;
          slot.state = nextState;
          publish(slot);
        },
        async (error: unknown) => {
          if (!isActiveRun()) return;
          const cancelled = abort.signal.aborted;
          const message = error instanceof Error ? error.message : String(error);
          if (!cancelled)
            options.log.warn({ err: error, notebook: slot.notebook, provider }, "agent run failed");
          const changedCells = await recordCheckpoint();
          const finishedAt = options.now().toISOString();
          if (!isActiveRun()) return;
          const finalStepStatus: "ok" | "error" = cancelled ? "ok" : "error";
          const finalTurnStatus: "cancelled" | "error" = cancelled ? "cancelled" : "error";
          const clearStaleSession =
            !cancelled && sessionPlan.resumeSessionId !== null && isStaleSessionError(error);
          // a stopped turn is still part of the conversation; a failed switch leaves the other provider's session alone
          const keptSession =
            capturedSessionId !== null && (cancelled || slot.state.sessionId === null)
              ? { sessionId: capturedSessionId, sessionProvider: provider }
              : {};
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
            ...(clearStaleSession ? { sessionId: null, sessionProvider: null } : keptSession),
            turns,
          };
          await persistState(slot, nextState);
          if (!isActiveRun()) return;
          slot.abort = null;
          slot.state = nextState;
          publish(slot);
        },
      )
      .finally(() => {
        stopJournal();
        recorded.end();
        if (slot.runningPromise === runPromise) slot.runningPromise = null;
      });
    slot.runningPromise = runPromise;

    return { runId, provider, access };
  };

  const stopBusListen = options.bus.listen((event) => {
    if (event.type === "notebook.moved") {
      void migrateNotebook(event.data.path, event.data.to);
    }
  });

  return {
    providers: async () => {
      const settings = options.workspace.settings.current();
      const detected = await detectProviders(settings, options.now);
      return {
        providers: [...detected.providers],
        defaultProvider: detected.defaultProvider,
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
      const restored = loadPersistedAgentBundleSync(options.workspace.facts.root, notebook);
      if (restored === null) return emptyAgentState;
      const created: NotebookSlot = {
        notebook,
        state: restored.state,
        abort: null,
        runningPromise: null,
        httpConversation: { messages: [] },
        checkpoints: new Map(restored.checkpoints),
        journal: null,
        saveGen: 0,
        saveQueue: Promise.resolve(),
        starting: false,
      };
      slots.set(notebook, created);
      return restored.state;
    },

    prompt: async (request) => {
      const session = await options.workspace.notebooks.require(request.notebook);
      const slot = slotOf(session.ref);
      if (slot.state.running || slot.starting) {
        throw new JsnbError({
          name: "AgentBusy",
          message: "An agent run is already in progress for this notebook. Stop it first.",
          data: { notebook: session.ref },
        });
      }
      slot.starting = true;
      try {
        return await startTurn(request, session, slot);
      } finally {
        slot.starting = false;
      }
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
        publish(slot);
        slot.saveQueue = slot.saveQueue
          .then(() => deletePersistedAgentState(options.workspace.facts.root, slot.notebook))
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
      const slot = slotOf(nbRef);
      const turn = slot.state.turns.find((t) => t.id === runId);
      if (turn === undefined) {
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
      if (turn.reverted === true) return { reverted: 0, kept: [] };

      const checkpoint =
        slot.checkpoints.get(runId) ??
        options.workspace.history.read(session, (store, row) => turnCheckpoint(store, row, runId));
      if (checkpoint === undefined) return { reverted: 0, kept: turn.changedCells ?? [] };

      const editor = { client: "ui" as const };
      const currentIds = new Set(session.state().cells.map((c) => c.id));
      const beforeById = new Map(checkpoint.beforeCells.map((c) => [c.id, c]));
      const deletedSet = new Set(checkpoint.deletedIds);
      const afterStamps = checkpoint.afterStamps;
      const skipped: CellId[] = [];
      let reverted = 0;

      const reopen = ({ id, meta }: (typeof checkpoint.beforeCells)[number]): void => {
        if (meta.lastEdit?.review !== undefined) session.reopenReview(id, meta.lastEdit);
      };

      const undo = (): void => {
        // 1. Re-add cells deleted during this turn in their original order, preserving all non-lastEdit metadata.
        for (let i = 0; i < checkpoint.beforeCells.length; i++) {
          const entry = checkpoint.beforeCells[i];
          if (entry === undefined || !deletedSet.has(entry.id) || currentIds.has(entry.id))
            continue;
          let after: CellId | null = null;
          for (let j = i - 1; j >= 0; j--) {
            const prev = checkpoint.beforeCells[j];
            if (prev !== undefined && currentIds.has(prev.id)) {
              after = prev.id;
              break;
            }
          }
          session.add({ id: entry.id, type: entry.type, source: entry.source, after }, editor);
          const restMeta = Object.fromEntries(
            Object.entries(entry.meta).filter(([key]) => key !== "lastEdit"),
          );
          if (Object.keys(restMeta).length > 0) {
            session.update({ cell: entry.id, meta: restMeta }, editor);
          }
          reopen(entry);
          currentIds.add(entry.id);
          reverted += 1;
        }

        // 2. Restore cells edited during this turn only if unmodified since the turn ended.
        const currentById = new Map(session.state().cells.map((c) => [c.id, c]));
        for (const id of checkpoint.editedIds) {
          const before = beforeById.get(id);
          const current = currentById.get(id);
          if (before === undefined || current === undefined) continue;
          if (current.source === before.source && current.type === before.type) continue; // put back by hand already
          const stamp = afterStamps?.[id];
          if (
            before.redacted === true ||
            (stamp !== undefined &&
              (textHash(current.source) !== stamp.hash || current.type !== stamp.type))
          ) {
            skipped.push(id);
            continue;
          }
          if (current.source !== before.source || current.type !== before.type) {
            session.update({ cell: id, source: before.source, type: before.type }, editor);
            // an earlier edit is to review again, unless the user has kept it since, with this turn's
            if (current.meta.lastEdit?.review !== undefined) reopen(before);
            reverted += 1;
          }
        }

        // 3. Delete cells added during this turn only if unmodified since the turn ended.
        for (const id of checkpoint.addedIds) {
          const current = currentById.get(id);
          if (!currentIds.has(id) || current === undefined) continue;
          const stamp = afterStamps?.[id];
          if (
            stamp !== undefined &&
            (textHash(current.source) !== stamp.hash || current.type !== stamp.type)
          ) {
            skipped.push(id);
            continue;
          }
          session.remove(id, editor);
          currentIds.delete(id);
          reverted += 1;
        }
      };
      options.workspace.history.grouped(session, { kind: "undo" }, undo);

      if (skipped.length > 0) {
        options.log.warn(
          { notebook: nbRef, runId, skipped },
          "cells changed since the turn, or whose earlier code held a secret, were left as they are",
        );
      }

      if (reverted > 0 || skipped.length === 0) {
        updateTurn(slot, runId, (t) => ({ ...t, reverted: true }));
        await persistState(slot, slot.state);
      }
      return { reverted, kept: skipped };
    },

    acceptTurn: async (notebook, runId) => {
      const session = await options.workspace.notebooks.require(notebook);
      const nbRef = session.ref;
      const slot = slotOf(nbRef);
      const turn = slot.state.turns.find((t) => t.id === runId);
      if (turn === undefined) {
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
        const edit = current?.meta.lastEdit;
        if (edit?.review !== undefined && isEditOfTurn(turn, edit)) {
          session.markReviewed(id);
          accepted += 1;
        }
      }
      if (accepted > 0) {
        await persistState(slot, slot.state);
      }
      return { accepted };
    },

    changeFollowed: async (notebook, { was, cell }) => {
      const slot = slotOf(notebook);
      slot.journal?.follow(cell.id, was, cell.source);
      const hash = textHash(was);
      let changed = false;
      for (const [runId, checkpoint] of slot.checkpoints) {
        const stamp = checkpoint.afterStamps?.[cell.id];
        if (stamp?.hash !== hash || stamp.type !== cell.type) continue;
        const now = { ...stamp, hash: textHash(cell.source) };
        slot.checkpoints.set(runId, {
          ...checkpoint,
          afterStamps: { ...checkpoint.afterStamps, [cell.id]: now },
        });
        changed = true;
      }
      if (changed) await persistState(slot, slot.state);
    },

    installMcp: async (provider) => {
      const result = await installProviderMcp(provider);
      if (result.ok) resetProviderCache();
      return result;
    },

    moveNotebook: (from, to) => migrateNotebook(from, to),

    removeNotebook: async (notebook) => {
      const slot = slots.get(notebook);
      if (slot !== undefined) {
        slot.abort?.abort();
        slot.abort = null;
        slot.checkpoints.clear();
        slots.delete(notebook);
        await slot.saveQueue.catch(() => undefined);
      }
      await deletePersistedAgentState(options.workspace.facts.root, notebook);
    },

    close: async () => {
      stopBusListen();
      const pending: Promise<void>[] = [];
      for (const slot of slots.values()) {
        slot.abort?.abort();
        slot.abort = null;
        if (slot.runningPromise !== null) pending.push(slot.runningPromise);
        pending.push(slot.saveQueue);
      }
      if (pending.length > 0) {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => setTimeout(resolve, 4000).unref()),
        ]);
      }
      for (const slot of slots.values()) slot.checkpoints.clear();
      slots.clear();
    },
  };
}
