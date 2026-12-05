// Who asked for a run or made an edit: the connection's declaration, the one rule that says whether that is the user,
// an agent or the file on disk, and the words every surface says a run's requester with.
import { z } from "zod";

export const ClientKind = z.enum(["ui", "cli", "mcp", "file"]);
export type ClientKind = z.infer<typeof ClientKind>;

/** Who asked for a run: the client the connection declared and the agent name it gave. */
export const Requester = z.object({ client: ClientKind, agent: z.string().optional() }).readonly();
export type Requester = z.infer<typeof Requester>;

export type Actor = "user" | "agent" | "external";

/**
 * The page is the user and the file on disk is external. MCP is always an agent. The CLI is an agent only when it
 * declared an agent's name; without one it is the person at a terminal, so the user. Edits (`EditInfo.by`) and runs
 * both go by it, so the two never disagree.
 */
export function actorOf(by: Requester): Actor {
  if (by.client === "ui") return "user";
  if (by.client === "file") return "external";
  if (by.client === "mcp") return "agent";
  return by.agent === undefined ? "user" : "agent";
}

/** The longest agent name kept, in characters. */
export const agentNameMax = 64;

// control and format characters (a newline, an escape sequence, a bidi override) and the line and paragraph separators
const unprintable = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/**
 * An agent name as it came from outside (a header, a query parameter, an environment variable, a flag) made safe to
 * show, store and print: one line, no control characters, runs of spaces as one, at most `agentNameMax` characters;
 * undefined when nothing is left.
 */
export function agentName(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const line = raw.replace(unprintable, " ").replace(/\s+/gu, " ").trim();
  const name = Array.from(line).slice(0, agentNameMax).join("").trim();
  return name === "" ? undefined : name;
}

const clientWords: Readonly<Record<ClientKind, string>> = {
  ui: "you",
  cli: "the CLI",
  mcp: "MCP",
  file: "the file",
};

/** "you", "the CLI", "MCP", "claude-code over MCP". */
export function requesterWords(by: Requester): string {
  if (by.client === "ui") return clientWords.ui;
  return by.agent === undefined
    ? clientWords[by.client]
    : `${by.agent} over ${clientWords[by.client]}`;
}

/** "run by claude-code over MCP", "run over the CLI"; null for a run the user asked for at the page, or no requester.
 * A run over the CLI with no agent named is the user's at a terminal: it has words, and `actorOf` says it is no agent's. */
export function runByWords(by: Requester | undefined): string | null {
  if (by === undefined || by.client === "ui") return null;
  const over = `over ${clientWords[by.client]}`;
  return by.agent === undefined ? `run ${over}` : `run by ${by.agent} ${over}`;
}
