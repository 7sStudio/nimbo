// Bound daemon handlers for the in-UI live agent commands.
import { agentCancel, agentPrompt, agentProviders, agentReset, agentState } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function agentHandlers({ agent }: Services): readonly Bound[] {
  return [
    bind(agentProviders, async () => {
      const res = await agent.providers();
      return { ...res, providers: [...res.providers] };
    }),
    bind(agentState, ({ notebook }) => {
      const st = agent.state(notebook);
      return { ...st, turns: [...st.turns] };
    }),
    bind(agentPrompt, ({ notebook, prompt, cell, provider, scope }) =>
      agent.prompt({
        notebook,
        prompt,
        ...(cell === undefined ? {} : { cell }),
        ...(provider === undefined ? {} : { provider }),
        ...(scope === undefined ? {} : { scope }),
      }),
    ),
    bind(agentCancel, ({ notebook }) => agent.cancel(notebook)),
    bind(agentReset, ({ notebook }) => agent.reset(notebook)),
  ];
}
