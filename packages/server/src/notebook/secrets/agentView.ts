// What an agent reads: every answer and event the daemon sends a connection that is not the page (the CLI, MCP, any
// other client) passes the daemon's whole redaction when the secrets.* settings let the page or the logs hold secrets
// as they are but not agents. The person's own configuration (settings and keybindings) is no cell's output and goes
// as it is, so its descriptions keep the key prefixes they name.
import { redactDeep } from "../../files/secrets/deep.js";
import type { DaemonRedactor } from "../../files/secrets/redactor.js";

/** How a connection declared itself: the page is `ui`. */
type Caller = { readonly client: string };

const configuration = /^(?:settings|keybindings)\./u;

export type AgentView = {
  /** `value` as the connection of `declaration` may read it, for the command or event named `name`. */
  readonly filter: (caller: Caller, name: string, value: unknown) => unknown;
};

export function createAgentView(redactor: Pick<DaemonRedactor, "policy" | "redact">): AgentView {
  return {
    filter: (caller, name, value) => {
      if (caller.client === "ui" || configuration.test(name)) return value;
      if (!redactor.policy().agentReadsNeedRedaction) return value;
      return redactDeep(value, redactor.redact);
    },
  };
}
