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
    bind(
      agentPrompt,
      ({
        notebook,
        prompt,
        cell,
        selection,
        provider,
        model,
        effort,
        mentions,
        scope,
        tools,
        mode,
      }) =>
        agent.prompt({
          notebook,
          prompt,
          ...(cell === undefined ? {} : { cell }),
          ...(selection === undefined ? {} : { selection }),
          ...(provider === undefined ? {} : { provider }),
          ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
          ...(mentions === undefined ? {} : { mentions }),
          ...(scope === undefined ? {} : { scope }),
          ...(tools === undefined ? {} : { tools }),
          ...(mode === undefined ? {} : { mode }),
        }),
    ),
    bind(agentCancel, ({ notebook }) => agent.cancel(notebook)),
    bind(agentReset, ({ notebook }) => agent.reset(notebook)),
    bind(agentRevertTurn, ({ notebook, runId }) => agent.revertTurn(notebook, runId)),
    bind(agentAcceptTurn, ({ notebook, runId }) => agent.acceptTurn(notebook, runId)),
    bind(agentInstallMcp, ({ provider }) => agent.installMcp(provider)),
  ];
}
