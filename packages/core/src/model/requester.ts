// Who asked for a run or made an edit: the connection's declaration, the one rule that says whether that is the user
// at the page, an agent or the file on disk, and the words every surface says a run's requester with.
import { z } from "zod";

export const ClientKind = z.enum(["ui", "cli", "mcp", "file"]);
export type ClientKind = z.infer<typeof ClientKind>;

/** Who asked for a run: the client the connection declared and the agent name it gave. */
export const Requester = z.object({ client: ClientKind, agent: z.string().optional() }).readonly();
export type Requester = z.infer<typeof Requester>;

/** The page is the user and the file on disk is external; the CLI and MCP are an agent, named or not. Edits
 * (`EditInfo.by`) and runs both go by it, so the two never disagree. */
export const actorOf = (client: ClientKind): "user" | "agent" | "external" =>
  client === "ui" ? "user" : client === "file" ? "external" : "agent";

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

/** "run by claude-code over MCP", "run over the CLI"; null for a run the user asked for at the page, or no requester. */
export function runByWords(by: Requester | undefined): string | null {
  if (by === undefined || actorOf(by.client) === "user") return null;
  const over = `over ${clientWords[by.client]}`;
  return by.agent === undefined ? `run ${over}` : `run by ${by.agent} ${over}`;
}
