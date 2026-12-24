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

/** How far the agent may go: the notebook's own tools; the workspace's files too; or everything, without asking and in
 * every mode. */
export const AgentAccess = z.enum(["notebook", "workspace", "full"]);
export type AgentAccess = z.infer<typeof AgentAccess>;

export const AgentMode = z.enum(["agent", "plan", "ask"]);
export type AgentMode = z.infer<typeof AgentMode>;

export const AgentSelection = z
  .object({
    cell: CellId,
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    startCol: z.number().int().min(1).optional(),
    endCol: z.number().int().min(1).optional(),
    text: z.string().min(1).max(50_000),
  })
  .readonly();
export type AgentSelection = z.infer<typeof AgentSelection>;

export const AgentProviderInfo = z
  .object({
    id: AgentProviderId,
    name: z.string(),
    kind: z.enum(["cli", "http"]),
    available: z.boolean(),
    version: z.string().optional(),
    detail: z.string().optional(),
    transport: z.enum(["mcp", "cli"]).optional(),
    mcpConfigured: z.boolean().optional(),
    /** With notebook access it has the notebook's tools and nothing else; without this it has a shell all the same. */
    confined: z.boolean().optional(),
  })
  .readonly();
export type AgentProviderInfo = z.infer<typeof AgentProviderInfo>;

export const AgentModelInfo = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    efforts: z.array(z.string().min(1)).readonly().optional(),
    defaultEffort: z.string().min(1).optional(),
  })
  .readonly();
export type AgentModelInfo = z.infer<typeof AgentModelInfo>;

export const AgentMention = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cell"), cell: CellId }),
  z.object({ kind: z.literal("variable"), name: z.string().min(1) }),
  z.object({ kind: z.literal("file"), path: z.string().min(1) }),
  z.object({ kind: z.literal("errors") }),
]);
export type AgentMention = z.infer<typeof AgentMention>;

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
    selection: AgentSelection.optional(),
    mentions: z.array(AgentMention).readonly().optional(),
    mode: AgentMode.optional(),
    provider: AgentProviderId,
    model: z.string().optional(),
    effort: z.string().optional(),
    access: AgentAccess.default("notebook"),
    status: AgentTurnStatus,
    startedAt: z.string(),
    endedAt: z.string().optional(),
    steps: z.array(AgentStep).readonly(),
    text: z.string(),
    error: z.string().optional(),
    missingSecrets: z.array(z.string()).readonly().optional(),
    changedCells: z.array(CellId).readonly().optional(),
    reverted: z.boolean().optional(),
    /** The notebook in local history as the turn found it. */
    before: z.number().int().positive().optional(),
  })
  .readonly();
export type AgentTurn = z.infer<typeof AgentTurn>;

/** Whether a cell's last edit was made while `turn` ran: its own, not one an agent outside the chat made since. */
export const isEditOfTurn = (
  turn: Pick<AgentTurn, "startedAt" | "endedAt">,
  edit: { readonly at: string },
): boolean => edit.at >= turn.startedAt && (turn.endedAt === undefined || edit.at <= turn.endedAt);

export const AgentNotebookState = z.object({
  running: z.boolean(),
  activeRunId: z.string().nullable(),
  activeCell: CellId.nullable(),
  sessionId: z.string().nullable(),
  sessionProvider: AgentProviderId.nullable().default(null),
  turns: z.array(AgentTurn).readonly(),
});
export type AgentNotebookState = z.infer<typeof AgentNotebookState>;

export const emptyAgentState: AgentNotebookState = {
  running: false,
  activeRunId: null,
  activeCell: null,
  sessionId: null,
  sessionProvider: null,
  turns: [],
};
