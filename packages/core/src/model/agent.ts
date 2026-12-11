// Live in-UI agent state: detected CLI & HTTP providers, tool-call steps, turns, and per-notebook status.
import { z } from "zod";

import { CellId } from "./ids.js";

export const AgentProviderId = z.enum([
  "claude",
  "antigravity",
  "cursor",
  "codex",
  "gemini",
  "opencode",
  "grok",
  "http",
]);
export type AgentProviderId = z.infer<typeof AgentProviderId>;

export const AgentScope = z.enum(["notebook", "workspace"]);
export type AgentScope = z.infer<typeof AgentScope>;

export const AgentProviderInfo = z
  .object({
    id: AgentProviderId,
    name: z.string(),
    kind: z.enum(["cli", "http"]),
    available: z.boolean(),
    version: z.string().optional(),
    detail: z.string().optional(),
  })
  .readonly();
export type AgentProviderInfo = z.infer<typeof AgentProviderInfo>;

export const AgentStep = z
  .object({
    id: z.string(),
    tool: z.string(),
    summary: z.string(),
    cell: CellId.optional(),
    status: z.enum(["running", "ok", "error"]),
    detail: z.string().optional(),
  })
  .readonly();
export type AgentStep = z.infer<typeof AgentStep>;

export const AgentTurnStatus = z.enum(["running", "ok", "cancelled", "error"]);
export type AgentTurnStatus = z.infer<typeof AgentTurnStatus>;

export const AgentTurn = z
  .object({
    id: z.string(),
    prompt: z.string(),
    cell: CellId.optional(),
    provider: AgentProviderId,
    scope: AgentScope,
    status: AgentTurnStatus,
    startedAt: z.string(),
    endedAt: z.string().optional(),
    steps: z.array(AgentStep).readonly(),
    text: z.string(),
    error: z.string().optional(),
    missingSecrets: z.array(z.string()).readonly().optional(),
  })
  .readonly();
export type AgentTurn = z.infer<typeof AgentTurn>;

export const AgentNotebookState = z.object({
  running: z.boolean(),
  activeRunId: z.string().nullable(),
  activeCell: CellId.nullable(),
  sessionId: z.string().nullable(),
  turns: z.array(AgentTurn).readonly(),
});
export type AgentNotebookState = z.infer<typeof AgentNotebookState>;

export const emptyAgentState: AgentNotebookState = {
  running: false,
  activeRunId: null,
  activeCell: null,
  sessionId: null,
  turns: [],
};
