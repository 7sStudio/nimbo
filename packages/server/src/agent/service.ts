// Per-notebook live agent orchestrator: manages runs, provider selection, cancellation,
// conversation sessions, and broadcasts `agent.state` events on the daemon's event bus.
import { randomBytes } from "node:crypto";

import type {
  AgentNotebookState,
  AgentProviderId,
  AgentProviderInfo,
  AgentScope,
  AgentStep,
  AgentTurn,
  CellId,
} from "@jsnb/core";
import { JsnbError, emptyAgentState } from "@jsnb/core";

import type { Dispatch } from "../commands/dispatch.js";
import type { EventBus } from "../events/bus.js";
import type { Log } from "../events/log.js";
import type { Workspace } from "../notebook/workspace/workspace.js";
import { runCliAgent } from "./cliDriver.js";
import { detectProviders } from "./detect.js";
import type { HttpConversation } from "./httpDriver.js";
import { runHttpAgent } from "./httpDriver.js";
import { buildSystemPrompt, buildTurnPrompt, extractMissingSecrets } from "./prompt.js";

export type PromptRequest = {
  readonly notebook: string;
  readonly prompt: string;
  readonly cell?: CellId;
  readonly provider?: AgentProviderId;
  readonly scope?: AgentScope;
};

export type AgentService = {
  readonly providers: () => Promise<{
    readonly providers: readonly AgentProviderInfo[];
    readonly defaultProvider: AgentProviderId | null;
    readonly defaultScope: AgentScope;
  }>;
  readonly state: (notebook: string) => AgentNotebookState;
  readonly prompt: (request: PromptRequest) => Promise<{
    readonly runId: string;
    readonly provider: AgentProviderId;
    readonly scope: AgentScope;
  }>;
  readonly cancel: (notebook: string) => { readonly cancelled: boolean };
  readonly reset: (notebook: string) => { readonly ok: true };
  readonly close: () => void;
};

type NotebookSlot = {
  state: AgentNotebookState;
  abort: AbortController | null;
  httpConversation: HttpConversation;
};

const maxTurnsPerNotebook = 30;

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
    const created: NotebookSlot = {
      state: emptyAgentState,
      abort: null,
      httpConversation: { messages: [] },
    };
    slots.set(notebook, created);
    return created;
  };

  const publish = (notebook: string, slot: NotebookSlot): void => {
    options.bus.emit(notebook, "agent.state", slot.state);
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

    state: (notebook) => slots.get(notebook)?.state ?? emptyAgentState,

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
            "No agent provider is available. Install Claude Code (`claude`), Cursor CLI (`cursor-agent`), Codex (`codex`), Gemini CLI (`gemini`), Grok Build (`grok`), or OpenCode, or configure `agent.http.baseUrl` in User Settings.",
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
      const runId = `ag_${randomBytes(4).toString("hex")}`;
      const notebookState = session.state();
      const diagnostics = await options.workspace.language.diagnostics(nbRef).catch(() => []);
      const { errors } = session.errors();
      const promptCtx = {
        notebook: notebookState,
        workspaceRoot: options.workspace.facts.root,
        userPrompt: request.prompt,
        ...(request.cell === undefined ? {} : { targetCell: request.cell }),
        diagnostics,
        errors: errors.map((e) => ({ cell: e.cell, error: e.error })),
        scope,
      };
      const systemPrompt = buildSystemPrompt(promptCtx);
      const turnPrompt = buildTurnPrompt(promptCtx);

      const newTurn: AgentTurn = {
        id: runId,
        prompt: request.prompt,
        ...(request.cell === undefined ? {} : { cell: request.cell }),
        provider,
        scope,
        status: "running",
        startedAt: options.now().toISOString(),
        steps: [],
        text: "",
      };
      const abort = new AbortController();
      slot.abort = abort;
      slot.state = {
        ...slot.state,
        running: true,
        activeRunId: runId,
        activeCell: request.cell ?? null,
        turns: [...slot.state.turns.slice(-(maxTurnsPerNotebook - 1)), newTurn],
      };
      publish(nbRef, slot);

      const callbacks = {
        onSessionId: (id: string): void => {
          if (slot.state.sessionId !== id) {
            slot.state = { ...slot.state, sessionId: id };
            publish(nbRef, slot);
          }
        },
        onStepStart: (step: AgentStep): void => {
          updateTurn(nbRef, slot, runId, (turn) => {
            const exists = turn.steps.some((s) => s.id === step.id);
            const steps = exists
              ? turn.steps.map((s) => (s.id === step.id ? step : s))
              : [...turn.steps, step];
            return { ...turn, steps };
          });
        },
        onStepDone: (id: string, status: "ok" | "error", detail?: string): void => {
          updateTurn(nbRef, slot, runId, (turn) => ({
            ...turn,
            steps: turn.steps.map((s) =>
              s.id === id ? { ...s, status, ...(detail === undefined ? {} : { detail }) } : s,
            ),
          }));
        },
        onText: (text: string, append: boolean): void => {
          updateTurn(nbRef, slot, runId, (turn) => ({
            ...turn,
            text: append ? `${turn.text}${text}` : text,
          }));
        },
        onActiveCell: (cell: CellId | null): void => {
          if (slot.state.activeCell !== cell) {
            slot.state = { ...slot.state, activeCell: cell };
            publish(nbRef, slot);
          }
        },
      };

      const runPromise =
        provider === "http"
          ? runHttpAgent({
              settings,
              systemPrompt,
              turnPrompt,
              dispatch: options.dispatch(),
              conversation: slot.httpConversation,
              signal: abort.signal,
              callbacks,
            })
          : runCliAgent({
              provider,
              binary: detected.binaries.get(provider) ?? provider,
              workspaceRoot: options.workspace.facts.root,
              notebookPath: nbRef,
              systemPrompt,
              turnPrompt,
              scope,
              sessionId: slot.state.sessionId,
              signal: abort.signal,
              callbacks,
            });

      void runPromise.then(
        () => {
          if (slot.abort === abort) slot.abort = null;
          const finishedAt = options.now().toISOString();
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
            };
          });
          slot.state = {
            ...slot.state,
            running: false,
            activeRunId: null,
            activeCell: null,
            turns,
          };
          publish(nbRef, slot);
        },
        (error: unknown) => {
          if (slot.abort === abort) slot.abort = null;
          const cancelled = abort.signal.aborted;
          const message = error instanceof Error ? error.message : String(error);
          if (!cancelled)
            options.log.warn({ err: error, notebook: nbRef, provider }, "agent run failed");
          const finishedAt = options.now().toISOString();
          const finalStepStatus: "ok" | "error" = cancelled ? "ok" : "error";
          const finalTurnStatus: "cancelled" | "error" = cancelled ? "cancelled" : "error";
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
            };
          });
          slot.state = {
            ...slot.state,
            running: false,
            activeRunId: null,
            activeCell: null,
            turns,
          };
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

    reset: (notebook) => {
      const slot = slots.get(notebook);
      if (slot !== undefined) {
        slot.abort?.abort();
        slot.abort = null;
        slot.httpConversation = { messages: [] };
        slot.state = emptyAgentState;
        publish(notebook, slot);
      }
      return { ok: true };
    },

    close: () => {
      for (const slot of slots.values()) {
        slot.abort?.abort();
        slot.abort = null;
      }
      slots.clear();
    },
  };
}
