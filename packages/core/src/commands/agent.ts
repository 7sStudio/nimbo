// Daemon-internal commands for the in-UI live agent (hidden from MCP tools/list so an agent cannot spawn itself).
import { z } from "zod";

import {
  AgentNotebookState,
  AgentProviderId,
  AgentProviderInfo,
  AgentScope,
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
    defaultScope: AgentScope,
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
    provider: AgentProviderId.optional(),
    scope: AgentScope.optional(),
  }),
  output: z.object({
    runId: z.string(),
    provider: AgentProviderId,
    scope: AgentScope,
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
