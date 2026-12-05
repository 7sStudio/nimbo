// Who the CLI says it calls for: an agent's name sent as `X-Jsnb-Agent`, or none. With a name the daemon takes the
// CLI's edits and runs as that agent's (an edit waits for review); without one, as the person at a terminal. The
// `--agent` flag wins, then NIMBO_AGENT, then the environment a known coding agent sets in the shells it runs commands
// in. Set but empty, the flag or the variable says no agent, even inside such an environment. Whether stdin or stdout
// is a terminal says nothing either way: scripts, CI and pipes are people's tools too.
import { agentName } from "@jsnb/core";

import { InvalidArguments } from "../errors/cli.js";
import type { Io } from "../io/io.js";

/** A variable a coding agent sets in the environment of the commands it runs, and the name it stands for. `value`
 * left out: any non-empty value. */
type Marker = { readonly variable: string; readonly value?: string; readonly name: string };

// The first that matches names the agent: the variables set for the agent's own commands alone come before those a
// person's terminal inside the agent's app may carry too (CLAUDECODE, which IDE terminals also get, is last). Left
// out: what a person's terminal carries as much (TERM_PROGRAM, CURSOR_TRACE_ID, CLINE_ACTIVE, ROO_ACTIVE) and what
// only a sandbox sets (CODEX_SANDBOX, CURSOR_SANDBOX).
export const agentMarkers: readonly Marker[] = [
  { variable: "CLAUDE_CODE_CHILD_SESSION", value: "1", name: "claude-code" },
  { variable: "CODEX_CI", value: "1", name: "codex" },
  { variable: "GEMINI_CLI", value: "1", name: "gemini-cli" },
  { variable: "QWEN_CODE", value: "1", name: "qwen-code" },
  { variable: "KILO_PID", name: "kilo-code" },
  { variable: "OPENCODE", value: "1", name: "opencode" },
  { variable: "CRUSH", value: "1", name: "crush" },
  { variable: "GOOSE_TERMINAL", value: "1", name: "goose" },
  { variable: "COPILOT_CLI", value: "1", name: "copilot-cli" },
  { variable: "COPILOT_AGENT", value: "1", name: "github-copilot" },
  { variable: "CURSOR_AGENT", name: "cursor" },
  { variable: "AGENT", value: "amp", name: "amp" },
  { variable: "CLAUDECODE", value: "1", name: "claude-code" },
];

/** Where the declaration came from: the flag, the variable, a marker's variable, or nothing. */
export type AgentDeclaration = {
  readonly agent: string | undefined;
  readonly from: string | null;
};

type Env = Io["env"];

function detected(env: Env): AgentDeclaration | undefined {
  const marker = agentMarkers.find(({ variable, value }) => {
    const set = env[variable];
    return set !== undefined && set !== "" && (value === undefined || set === value);
  });
  return marker === undefined ? undefined : { agent: marker.name, from: marker.variable };
}

/** The agent the CLI declares, from `--agent` (`flag`), NIMBO_AGENT, then a known agent's environment. */
export function declaredAgent(flag: string | undefined, env: Env): AgentDeclaration {
  if (flag !== undefined) return { agent: agentName(flag), from: "--agent" };
  const variable = env.NIMBO_AGENT;
  if (variable !== undefined) return { agent: agentName(variable), from: "NIMBO_AGENT" };
  return detected(env) ?? { agent: undefined, from: null };
}

/** The declaration of the CLI that runs over `io`. */
export const agentOf = (io: Pick<Io, "agent" | "env">): AgentDeclaration =>
  declaredAgent(io.agent, io.env);

/** "you (no agent named)", "agent claude-code (from CLAUDECODE)": what `nimbo status` and `nimbo doctor` say. */
export function declarationText({ agent, from }: AgentDeclaration): string {
  const source = from === null ? "" : ` (from ${from})`;
  return agent === undefined ? `you, no agent named${source}` : `agent ${agent}${source}`;
}

/**
 * `--agent <name>` or `--agent=<name>` taken out of the arguments wherever it stands before `--`; the last one wins.
 * Left in place for `nimbo mcp`, whose `install` has an `--agent` of its own and whose server names its agent itself.
 */
export function takeAgentFlag(argv: readonly string[]): {
  readonly argv: readonly string[];
  readonly agent?: string;
} {
  const end = argv.indexOf("--");
  const head = end === -1 ? argv : argv.slice(0, end);
  const command = head.find((arg, at) => !arg.startsWith("-") && head[at - 1] !== "--agent");
  if (command === "mcp") return { argv };
  const kept: string[] = [];
  let agent: string | undefined;
  for (let at = 0; at < head.length; at += 1) {
    const arg = head[at] ?? "";
    if (arg.startsWith("--agent=")) agent = arg.slice("--agent=".length);
    else if (arg === "--agent") {
      const value = head[at + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new InvalidArguments(
          { argument: arg, command: "" },
          "--agent takes the agent's name: --agent claude-code (--agent= for none).",
        );
      }
      agent = value;
      at += 1;
    } else kept.push(arg);
  }
  const rest = end === -1 ? kept : [...kept, ...argv.slice(end)];
  return agent === undefined ? { argv: rest } : { argv: rest, agent };
}
