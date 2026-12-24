// Daemon-internal commands for the in-UI live agent (hidden from MCP tools/list so an agent cannot spawn itself).
import { z } from "zod";

import {
  AgentAccess,
  AgentMention,
  AgentMode,
  AgentModelInfo,
  AgentNotebookState,
  AgentProviderId,
  AgentProviderInfo,
  AgentSelection,
} from "../model/agent.js";
import { CellId, NotebookRef } from "../model/ids.js";
import { defineCommand } from "./define.js";

const empty = z.object({});

export const agentProviders = defineCommand({
  name: "agent.providers",
  description: "List detected local agent CLIs and configured HTTP endpoints.",
  input: empty,
  output: z.object({
    providers: z.array(AgentProviderInfo),
    defaultProvider: AgentProviderId.nullable(),
  }),
  tags: { internal: true },
});

export const agentModels = defineCommand({
  name: "agent.models",
  description: "List available models for an agent provider.",
  input: z.object({ provider: AgentProviderId }),
  output: z.object({
    models: z.array(AgentModelInfo).readonly(),
  }),
  tags: { internal: true },
});

export const agentState = defineCommand({
  name: "agent.state",
  description: "Read the live agent status and conversation turns for a notebook.",
  input: z.object({ notebook: NotebookRef }),
  output: AgentNotebookState,
  tags: { internal: true },
});

export const agentPrompt = defineCommand({
  name: "agent.prompt",
  description: "Send a prompt to the notebook agent and run it live against this notebook.",
  input: z.object({
    notebook: NotebookRef,
    prompt: z.string().min(1),
    cell: CellId.optional(),
    selection: AgentSelection.optional(),
    provider: AgentProviderId.optional(),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    mentions: z.array(AgentMention).readonly().optional(),
    access: AgentAccess.optional(),
    mode: AgentMode.optional(),
  }),
  output: z.object({
    runId: z.string(),
    provider: AgentProviderId,
    access: AgentAccess,
  }),
  tags: { mutating: true, internal: true },
});

export const agentCancel = defineCommand({
  name: "agent.cancel",
  description: "Stop the running agent turn for a notebook.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({ cancelled: z.boolean() }),
  tags: { mutating: true, internal: true },
});

export const agentReset = defineCommand({
  name: "agent.reset",
  description: "Clear the agent session and conversation history for a notebook.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({ ok: z.literal(true) }),
  tags: { mutating: true, idempotent: true, internal: true },
});

export const agentRevertTurn = defineCommand({
  name: "agent.revertTurn",
  description:
    "Undo the agent's own cell changes of a turn; cells changed since, and the user's edits, are kept.",
  input: z.object({
    notebook: NotebookRef,
    runId: z.string().min(1),
  }),
  output: z.object({
    reverted: z.number().int().nonnegative(),
    /** Cells left as they are: changed since the turn, or whose earlier code held a secret that was not kept. */
    kept: z.array(CellId).readonly(),
  }),
  tags: { mutating: true, internal: true },
});

export const agentAcceptTurn = defineCommand({
  name: "agent.acceptTurn",
  description: "Mark every agent cell edit from a turn as reviewed.",
  input: z.object({
    notebook: NotebookRef,
    runId: z.string().min(1),
  }),
  output: z.object({ accepted: z.number().int().nonnegative() }),
  tags: { mutating: true, internal: true },
});

export const agentInstallMcp = defineCommand({
  name: "agent.installMcp",
  description: "Configure the Nimbo MCP server entry for a local agent CLI.",
  input: z.object({ provider: AgentProviderId }),
  output: z.object({ ok: z.boolean(), detail: z.string() }),
  tags: { mutating: true, internal: true },
});
