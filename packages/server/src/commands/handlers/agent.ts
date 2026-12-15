// Bound daemon handlers for the in-UI live agent commands.
import {
  agentAcceptTurn,
  agentCancel,
  agentInstallMcp,
  agentModels,
  agentPrompt,
  agentProviders,
  agentReset,
  agentRevertTurn,
  agentState,
} from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function agentHandlers({ agent }: Services): readonly Bound[] {
  return [
    bind(agentProviders, async () => {
      const res = await agent.providers();
      return { ...res, providers: [...res.providers] };
    }),
    bind(agentModels, ({ provider }) => agent.models(provider)),
    bind(agentState, ({ notebook }) => {
      const st = agent.state(notebook);
      return { ...st, turns: [...st.turns] };
    }),
    bind(agentPrompt, (input) => {
      const { notebook, prompt, cell, provider, model, effort, mentions, scope } = input;
      const rawTools: unknown = Reflect.get(input, "tools");
      const tools = rawTools === "all" || rawTools === "core" ? rawTools : undefined;
      return agent.prompt({
        notebook,
        prompt,
        ...(cell === undefined ? {} : { cell }),
        ...(provider === undefined ? {} : { provider }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(mentions === undefined ? {} : { mentions }),
        ...(scope === undefined ? {} : { scope }),
        ...(tools === undefined ? {} : { tools }),
      });
    }),
    bind(agentCancel, ({ notebook }) => agent.cancel(notebook)),
    bind(agentReset, ({ notebook }) => agent.reset(notebook)),
    bind(agentRevertTurn, ({ notebook, runId }) => agent.revertTurn(notebook, runId)),
    bind(agentAcceptTurn, ({ notebook, runId }) => agent.acceptTurn(notebook, runId)),
    bind(agentInstallMcp, ({ provider }) => agent.installMcp(provider)),
  ];
}
